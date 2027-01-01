// 尺子 B 的 --selftest：R1–R7 各一例；R5–R7 用注入的 now / 窗口样本，可复算。
// 样本在 os.tmpdir() 生成，跑完即删。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runRules, RULES } from './rules.mjs';
import { runWatch, scanIncremental } from './watch.mjs';
import { scanLog } from './log-events.mjs';
import { SELFTEST_KEYS } from './version.mjs';

const SCHEMA = JSON.parse(fs.readFileSync(new URL('../../handbook/schema/tables.json', import.meta.url), 'utf8'));
const GOLDEN = new URL('../../toy/golden/', import.meta.url).pathname;

/** 造一个 root：复制 golden 四件 + 指定日志内容。返回目录路径。 */
function fixture(name, logLines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fd-ev-${name}-`));
  for (const k of ['objects', 'actions', 'graph', 'verify']) fs.copyFileSync(path.join(GOLDEN, `${k}.md`), path.join(dir, `${k}.md`));
  if (logLines) { fs.mkdirSync(path.join(dir, 'logs')); fs.writeFileSync(path.join(dir, 'logs', '2026-11.md'), logLines.join('\n') + '\n'); }
  return dir;
}
const ev = (d, o, from, to, actor = '你', basis = '') => [`**${d}** · ${o} ${from} → ${to}`, `10:00 · ${actor} · 依据 ${basis || '报价 30000'}`];
const judge = (d, o, q, sub) => [`**${d}** · 判 ${o} ${q}`, sub];
const status = (rules, id) => rules.find((r) => r.gate === id).status;

/** 七例，每例只让目标条达到目标色。 */
const CASES = [
  { id: 'R1', want: 'red', why: '标题行格式漂移', log: [...ev('2026-11-01', 'I-001', '新询价', '评估中'), '**2026-11-02** · 坏行没有箭头', '10:00 · 你 · 依据 x', ...ev('2026-11-03', 'I-001', '评估中', '议价中')] },
  { id: 'R2', want: 'red', why: '迁移到未登记状态', log: ev('2026-11-01', 'I-001', '评估中', '已失联') },
  { id: 'R3', want: 'red', why: '主体写「系统」', log: ev('2026-11-01', 'I-001', '评估中', '议价中', '系统') },
  { id: 'R4', want: 'red', why: '判事件次行无依据', log: judge('2026-11-01', 'I-001', '要不要接', '10:00 · 你 · 结论：接') },
  { id: 'R5', want: 'yellow', why: '同一对象 ≥ 20 次事件且拒因 0', log: Array.from({ length: 20 }, (_, i) => ev('2026-11-01', 'I-001', '评估中', '议价中')).flat() },
  { id: 'R6', want: 'yellow', why: '日状态变更 8/10 ≥ 80%', log: Array.from({ length: 8 }, () => ev('2026-11-01', 'I-001', '评估中', '议价中')).flat() },
  { id: 'R7', want: 'grey', why: '对象 40 天无事件（now 注入）', log: ev('2026-10-01', 'I-001', '评估中', '议价中'), now: '2026-11-11' },
];

/** 断言清单（外部锚点，在 `tools/lib/version.mjs`）：期望通过数 = 清单长度，不写死数字。
 *  tally(key) 记**真实键**；收尾处键集合须与清单**完全相等**（缺键 = 删断言；多键 = 删清单项或插入假断言），
 *  且判据正本 RULES 每条须被覆盖。清单与断言分居两个文件，「清单项 + 断言」同文件一起删的同步削法不再成立。 */
const EXPECTED = SELFTEST_KEYS.events;
const ran = [];
const tally = (key) => { ran.push(key); };

export function runSelftest() {
  let pass = 0; const fails = [];
  // 绿侧：golden 日志形态（占位日期）→ R1 绿，无红
  const green = fixture('green', ['# 日志', '', '**YYYY-MM-DD** · I-001 新询价 → 评估中', 'HH:MM · 你 · 客户发来', '', '**YYYY-MM-DD** · 判 I-001 要不要接', 'HH:MM · 你 · 结论：看预算 · 依据 报价 30000']);
  const g = runRules({ root: green, schema: SCHEMA });
  const reds = g.filter((r) => r.status === 'red').map((r) => r.gate);
  if (!reds.length && g.find((r) => r.gate === 'R1').reading === 1) { pass++; tally('green'); console.log('  ✓ green · 占位日期 + 散文行 → 无红，R1=1.0（散文记黄）'); }
  else { fails.push(`green: 红 ${JSON.stringify(reds)} R1=${JSON.stringify(g.find((r) => r.gate === 'R1'))}`); console.log(`  ✗ green · ${JSON.stringify(g.map((r) => `${r.gate}=${r.status}`))}`); }
  fs.rmSync(green, { recursive: true, force: true });

  for (const c of CASES) {
    const dir = fixture(c.id, c.log);
    const rules = runRules({ root: dir, now: c.now, rateLimit: 10, schema: SCHEMA });
    const got = status(rules, c.id);
    const hardRed = rules.filter((r) => ['R1', 'R2', 'R3', 'R4'].includes(r.gate) && r.status === 'red').map((r) => r.gate);
    let ok = got === c.want && (c.want === 'red' ? hardRed.length === 1 && hardRed[0] === c.id : !hardRed.length);
    // R2 fail-open 封口（同一断言位，不另开一条）：状态表表头改一个字符 → 状态集合读不出 → R2 不得记绿
    if (c.id === 'R2') {
      const bad = fixture('r2hdr', c.log);
      const ob = path.join(bad, 'objects.md');
      fs.writeFileSync(ob, fs.readFileSync(ob, 'utf8').replace('| 对象 | 状态 | 谁能改到这一状态 |', '| 对象 | 状态X | 谁能改到这一状态 |'));
      const rb = runRules({ root: bad, now: c.now, rateLimit: 10, schema: SCHEMA }).find((r) => r.gate === 'R2');
      const sealed = rb.status !== 'green' && rb.fail.some((f) => /状态集合为空/.test(f.msg));
      if (!sealed) { ok = false; console.log(`  ✗ R2 fail-open 未封 · 表头改名后 R2=${rb.status} ${JSON.stringify(rb.fail)}`); }
      fs.rmSync(bad, { recursive: true, force: true });
    }
    if (ok) { pass++; tally(c.id); console.log(`  ✓ ${c.id} · ${c.why} → ${c.want}`); }
    else { fails.push(`${c.id}: 期望 ${c.want} 实得 ${got} · 红门 ${JSON.stringify(hardRed)}`); console.log(`  ✗ ${c.id} · 期望 ${c.want} 实得 ${got} · ${JSON.stringify(rules.map((r) => `${r.gate}=${r.status}`))}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 0/0 → 灰，不得记 1.0
  const empty = fixture('empty', null);
  const e = runRules({ root: empty, schema: SCHEMA });
  if (status(e, 'R1') === 'grey' && e.find((r) => r.gate === 'R1').reading === null) { pass++; tally('empty'); console.log('  ✓ R1 · 无日志 → grey，reading=null（不记 1.0）'); }
  else { fails.push('R1 0/0 未记 grey'); console.log('  ✗ R1 · 无日志未记 grey'); }
  fs.rmSync(empty, { recursive: true, force: true });

  // 增量：追加 1 事件后第二 tick 只解析新增（delta=1，R1 分母=1），events.jsonl 恰多 1 行
  {
    const dir = fixture('incr', ['**2026-11-01** · I-001 评估中 → 议价中', '10:00 · 你 · 依据 报价 30000', '']);
    const st = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-st-'));
    const t1 = runWatch({ root: dir, stateDir: st, schema: SCHEMA });
    fs.appendFileSync(path.join(dir, 'logs', '2026-11.md'), '**2026-11-02** · I-001 议价中 → 已接\n10:00 · 你 · 依据 报价 25000\n');
    const t2 = runWatch({ root: dir, stateDir: st, schema: SCHEMA });
    const t3 = runWatch({ root: dir, stateDir: st, schema: SCHEMA });
    const lines = fs.readFileSync(path.join(st, 'events.jsonl'), 'utf8').trim().split('\n').length;
    const okIncr = t1.delta.length === 1 && t2.delta.length === 1 && t2.rules.find((r) => r.gate === 'R1').reading === 1 && t3.delta.length === 0 && lines === 2 && t2.delta[0].line === 4;
    if (okIncr) { pass++; tally('incr'); console.log(`  ✓ 增量 · tick1=${t1.delta.length} tick2=${t2.delta.length}(R1 分母 1) tick3=${t3.delta.length} · events.jsonl=${lines}`); }
    else { fails.push(`增量: t1=${t1.delta.length} t2=${t2.delta.length} t3=${t3.delta.length} lines=${lines} line=${t2.delta[0]?.line}`); console.log(`  ✗ 增量 · ${JSON.stringify({ t1: t1.delta.length, t2: t2.delta.length, t3: t3.delta.length, lines, line: t2.delta[0]?.line })}`); }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(st, { recursive: true, force: true });
  }
  // 水位推进：watermarks[file] = 行数+1；末尾孤立标题行不推；--once 不推
  {
    const L = ['', '**2026-11-01** · I-001 评估中 → 议价中', '10:00 · 你 · 依据 x', '', '**2026-11-02** · I-001 议价中 → 已接'];
    const r = scanIncremental(L, 1);
    const okWm = r.events.length === 1 && r.nextWm === 5; // 末尾孤立标题行 L5 不收不推
    const r2 = scanIncremental([...L, '10:00 · 你 · 依据 y'], 5);
    const okWm2 = r2.events.length === 1 && r2.nextWm === 7 && r2.events[0].line === 5;
    const dir = fixture('wm', L.slice(1));
    const st = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-st-'));
    const once = runWatch({ root: dir, stateDir: st, once: true, schema: SCHEMA });
    const okOnce = Object.keys(once.state.watermarks).length === 0 && once.state.mode === 'once';
    if (okWm && okWm2 && okOnce) { pass++; tally('wm'); console.log('  ✓ 水位 · 孤立标题行不推(5) → 补次行后收并推(7) · --once 不推'); }
    else { fails.push(`水位: ${okWm} ${okWm2} ${okOnce}`); console.log(`  ✗ 水位 · ${JSON.stringify({ r, r2: { n: r2.events.length, wm: r2.nextWm, line: r2.events[0]?.line }, once: once.state })}`); }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(st, { recursive: true, force: true });
  }

  // W2：次行去重——标题 + 次行 → subLines 恰 1（原实现 push 两次）
  {
    const r = scanLog(['**2026-11-01** · I-001 评估中 → 议价中', '10:00 · 你 · 依据 x']);
    if (r.subLines.length === 1 && r.subLines[0] === 2 && r.events.length === 1 && r.events[0].subLine === 2) { pass++; tally('W2'); console.log('  ✓ W2 次行去重 · subLines=[2]（原 [2,2]）'); }
    else { fails.push(`W2: ${JSON.stringify(r.subLines)}`); console.log(`  ✗ W2 · subLines=${JSON.stringify(r.subLines)}`); }
  }
  // W1：alerts 累计——首 tick R2 red，空闲 tick 后仍含 R2 red、since 不变、无 R1 grey；window.alerts.R1 有 grey
  {
    const dir = fixture('w1', ['**2026-11-01** · I-001 评估中 → 已失联', '10:00 · 你 · 依据 x']);
    const st = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-st-'));
    const rd = () => JSON.parse(fs.readFileSync(path.join(st, 'alerts.json'), 'utf8'));
    runWatch({ root: dir, stateDir: st, schema: SCHEMA }); const a1 = rd();
    runWatch({ root: dir, stateDir: st, schema: SCHEMA }); const a2 = rd();
    const w = JSON.parse(fs.readFileSync(path.join(st, 'window.json'), 'utf8'));
    const r2 = a2.find((a) => a.gate === 'R2');
    const okW1 = a1.some((a) => a.gate === 'R2' && a.level === 'red') && r2 && r2.since === a1.find((a) => a.gate === 'R2').since && !a2.some((a) => a.level === 'grey') && w.alerts.R1?.grey === 1;
    if (okW1) { pass++; tally('W1'); console.log(`  ✓ W1 alerts 累计 · tick2 仍 R2 red（since 不变）· 无 grey · window.alerts.R1.grey=1`); }
    else { fails.push(`W1: ${JSON.stringify({ a1, a2, w: w.alerts })}`); console.log(`  ✗ W1 · ${JSON.stringify({ a1: a1.map((a) => [a.level, a.gate]), a2: a2.map((a) => [a.level, a.gate]), R1: w.alerts.R1 })}`); }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(st, { recursive: true, force: true });
  }

  // X3：--once 连跑两次 events.jsonl 行数不变（覆盖写，不翻倍）；incremental 仍追加
  {
    const dir = fixture('x3', ['**2026-11-01** · I-001 评估中 → 议价中', '10:00 · 你 · 依据 x', '', '**2026-11-02** · I-001 议价中 → 已接', '10:00 · 你 · 依据 y']);
    const st = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-st-'));
    const n = () => fs.readFileSync(path.join(st, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length;
    runWatch({ root: dir, stateDir: st, once: true, schema: SCHEMA }); const a = n();
    runWatch({ root: dir, stateDir: st, once: true, schema: SCHEMA }); const b = n();
    runWatch({ root: dir, stateDir: st, once: true, schema: SCHEMA }); const c = n();
    fs.rmSync(st, { recursive: true, force: true });
    runWatch({ root: dir, stateDir: st, schema: SCHEMA }); const d = n();
    runWatch({ root: dir, stateDir: st, schema: SCHEMA }); const e = n();
    const okX3 = a === 2 && b === 2 && c === 2 && d === 2 && e === 2;
    if (okX3) { pass++; tally('X3'); console.log(`  ✓ X3 --once ×3 → ${a}/${b}/${c} 不翻倍 · incremental ${d}/${e} 不重复`); }
    else { fails.push(`X3: ${a}/${b}/${c} ${d}/${e}`); console.log(`  ✗ X3 · once ${a}/${b}/${c} incr ${d}/${e}`); }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(st, { recursive: true, force: true });
  }

  // 条数闸：键集合须与外部清单完全相等（缺一个 / 多一个都红）+ 判据正本 RULES 每条须被覆盖。
  const missing = EXPECTED.filter((k) => !ran.includes(k));
  const extra = ran.filter((k) => !EXPECTED.includes(k));
  const uncovered = RULES.map(([id]) => id).filter((id) => !ran.includes(id));
  if (missing.length || extra.length || uncovered.length || ran.length !== EXPECTED.length) {
    const msg = `断言键集合不符：期望 ${EXPECTED.length} 条实得 ${ran.length} 条` +
      (missing.length ? `（缺 ${missing.join('、')}）` : '') + (extra.length ? `（多 ${extra.join('、')}）` : '') +
      (uncovered.length ? `（判据正本 RULES 未覆盖：${uncovered.join('、')}）` : '');
    fails.push(msg); console.log(`  ✗ ${msg}`);
  }

  console.log(`selftest check-events · ${pass} 过 / ${fails.length} 败`);
  return fails.length ? 1 : 0;
}
export function selftest() { return runSelftest(); }

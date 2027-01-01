// 尺子 A 的 --selftest：七门各一红 + golden 全绿 + 一条 cover / 一条 regress
// 样本在 os.tmpdir() 下生成，跑完即删；不碰仓内文件。
// 原则：每例只「因目标那门红」，断言红门集合 == {expected_gate}。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGates, GATES } from './gates.mjs';
import { coverageSet, judgeVerdict } from './report.mjs';
import { SELFTEST_KEYS } from './version.mjs';

const SCHEMA = JSON.parse(fs.readFileSync(new URL('../../handbook/schema/tables.json', import.meta.url), 'utf8'));
const GOLDEN = new URL('../../toy/golden/', import.meta.url).pathname;

/** 复制 golden 到临时目录，按 mutator 改写。 */
function fixture(mutator, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fd-selftest-${name}-`));
  fs.cpSync(GOLDEN, dir, { recursive: true });
  const f = (k) => path.join(dir, `${k}.md`);
  mutator && mutator({ dir, f, read: (k) => fs.readFileSync(f(k), 'utf8'), write: (k, s) => fs.writeFileSync(f(k), s) });
  return dir;
}

const CASES = [
  { gate: 'G1', name: 'header', why: '系统绑定表改一个列名（无其它门依赖此表，不连带）', run: (x) => x.write('objects', x.read('objects').replace('| 本体对象ID | 来源系统 | 取数端点 |', '| 对象ID | 来源系统 | 取数端点 |')) },
  { gate: 'G2', name: 'empty', why: '候选表挖一个空单元格', run: (x) => x.write('objects', x.read('objects').replace('| 询价 | 客户发来的一次报价请求 | I-001 | 邮件 |', '| 询价 | 客户发来的一次报价请求 |  | 邮件 |')) },
  { gate: 'G3', name: 'orphan-state', why: '加一个无产出且未标初始态的状态', run: (x) => x.write('objects', x.read('objects').replace('| 询价 | 已拒 |', '| 询价 | 已失联 | 你改 | 本表 | 不可回退 |\n| 询价 | 已拒 |')) },
  { gate: 'G4', name: 'dangling-target', why: '动作作用对象写成不存在的名字', run: (x) => x.write('actions', x.read('actions').replace('| 拒 | 询价 |', '| 拒 | 报价单 |')) },
  { gate: 'G5', name: 'object-without-action', why: '删「释放」动作，同批删 graph 对应行（排期失去动作，不连带 G4/G6）', run: (x) => { x.write('actions', x.read('actions').split('\n').filter((l) => !l.startsWith('| 释放 |')).join('\n')); x.write('graph', x.read('graph').split('\n').filter((l) => !l.includes('actions#动作表/释放')).join('\n')); } },
  { gate: 'G6', name: 'graph-bad-ref', why: 'graph 一行指回不存在的对象', run: (x) => x.write('graph', x.read('graph').replace('objects#对象候选表/排期', 'objects#对象候选表/报价单')) },
  { gate: 'G7', name: 'question-no-anchor', why: '答「是」的问题落点改成 —', run: (x) => x.write('verify', x.read('verify').replace('| 1 | 这一单该接、该拒，还是该议价 | 你 | 是 | `actions#动作表/接` |', '| 1 | 这一单该接、该拒，还是该议价 | 你 | 是 | — |')) },
];

/** 断言清单（外部锚点，在 `tools/lib/version.mjs`）：期望通过数 = 清单长度，不写死数字。
 *  tally(key) 记**真实键**；收尾处键集合须与清单**完全相等**（缺键 = 删断言；多键 = 删清单项或插入假断言），
 *  且判据正本 GATES 每条须被覆盖。清单与断言分居两个文件，「清单项 + 断言」同文件一起删的同步削法不再成立。 */
const EXPECTED = SELFTEST_KEYS.ontology;
const ran = [];
const tally = (key) => { ran.push(key); };
const PROFILE = new URL('../../templates/profile.md', import.meta.url).pathname;

/** 跑全部用例。返回 { pass, fail:[{case, detail}] }。 */
export function runSelftest() {
  const results = { pass: 0, fail: [] };
  // 绿侧：golden 七门全绿
  const g = runGates(GOLDEN, SCHEMA);
  const redG = g.gates.filter((x) => x.status === 'red').map((x) => x.gate);
  if (redG.length) results.fail.push({ case: 'golden-green', detail: `golden 应全绿，实红：${redG.join(',')} → ${JSON.stringify(g.gates.filter((x) => x.status === 'red').map((x) => x.fail[0]))}` });
  else { results.pass++; tally('golden-green'); }

  for (const c of CASES) {
    const dir = fixture(c.run, c.name);
    const r = runGates(dir, SCHEMA);
    const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    const line = r.gates.find((x) => x.gate === c.gate).fail[0]?.line ?? 0;
    const ok = reds.length === 1 && reds[0] === c.gate && line > 0;
    if (ok) { results.pass++; tally(c.gate); console.log(`  ✓ ${c.gate} ${c.name} · ${c.why} → 红 @ ${c.gate === 'G1' ? 'objects' : ''}:${line}`); }
    else { results.fail.push({ case: `${c.gate} ${c.name}`, detail: `红门集合 ${JSON.stringify(reds)} ≠ ["${c.gate}"]` }); console.log(`  ✗ ${c.gate} ${c.name} · 红门集合 ${JSON.stringify(reds)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // F3：同节两张表头相同的表 → G1 恰一条 fail，含「行 a / b」，无 TypeError
  {
    const dir = fixture(null, 'dup');
    const f = path.join(dir, 'objects.md'); const L = fs.readFileSync(f, 'utf8').split('\n');
    const i = L.indexOf('## 6. 关系表'); const hdr = L.find((l) => l.startsWith('| 对象 | 状态 | 谁能改到这一状态'));
    L.splice(i, 0, '', hdr, '|---|---|---|---|---|', '| 询价 | 已接 | 接动作产出已接 | 本表 | 不可回退 |');
    fs.writeFileSync(f, L.join('\n'));
    const r = runGates(dir, SCHEMA); const g1 = r.gates.find((x) => x.gate === 'G1');
    const okF3 = g1.status === 'red' && g1.fail.length === 1 && /行 \d+ \/ \d+/.test(g1.fail[0].msg) && Number.isInteger(g1.fail[0].line);
    if (okF3) { results.pass++; tally('F3'); console.log(`  ✓ F3 同节重复表 → G1 一条「${g1.fail[0].msg}」@ ${g1.fail[0].line}`); }
    else { results.fail.push({ case: 'F3', detail: JSON.stringify(g1) }); console.log(`  ✗ F3 · ${JSON.stringify(g1)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // F4：动作表表头红 → G3/G4/G5/G6 各只出一条「依赖动作表…」，不逐行假红；G2 绿
  {
    const dir = fixture((x) => x.write('actions', x.read('actions').replace('| 动作 | 作用对象 |', '| 动作 | 对象 |')), 'hdr');
    const r = runGates(dir, SCHEMA);
    const counts = Object.fromEntries(r.gates.map((x) => [x.gate, x.fail.length]));
    const want = { G1: 1, G2: 0, G3: 1, G4: 1, G5: 1, G6: 1 };
    const okF4 = Object.entries(want).every(([g, n]) => counts[g] === n) && !r.gates.some((x) => x.fail.some((f) => /无产出动作|指回不可解|落点不可解/.test(f.msg)));
    if (okF4) { results.pass++; tally('F4'); console.log(`  ✓ F4 动作表表头红 → ${r.gates.map((x) => `${x.gate}(${x.fail.length})`).join(' ')}`); }
    else { results.fail.push({ case: 'F4', detail: JSON.stringify(counts) }); console.log(`  ✗ F4 · ${JSON.stringify(counts)}\n${JSON.stringify(r.gates.flatMap((x) => x.fail))}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // N1：候选表表头红 → G1(1) G4(1) G5(1) G6(1)，G7 绿；无「不在对象候选表」「null·」
  {
    const dir = fixture((x) => x.write('objects', x.read('objects').replace('| 候选名称 | 业务定义 |', '| 候选 | 业务定义 |')), 'n1');
    const r = runGates(dir, SCHEMA); const c = Object.fromEntries(r.gates.map((x) => [x.gate, x.fail.length]));
    const bad = r.gates.some((x) => x.fail.some((f) => /不在对象候选表|null·/.test(f.msg)));
    const okN1 = c.G1 === 1 && c.G4 === 1 && c.G5 === 1 && c.G6 === 1 && c.G7 === 0 && !bad;
    if (okN1) { results.pass++; tally('N1'); console.log('  ✓ N1 候选表表头红 → G1(1) G4(1) G5(1) G6(1) G7 绿，无行级'); }
    else { results.fail.push({ case: 'N1', detail: JSON.stringify(c) }); console.log(`  ✗ N1 · ${JSON.stringify(c)} bad=${bad}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // N2：状态表缺节（删 objects.md §5）→ G1(1 缺节) G3(1) G4(1) G6(1) G7(1)；全为依赖条 line=0；无「无产出」「落点不可解」
  {
    const dir = fixture((x) => { const L = x.read('objects').split('\n'); const i = L.indexOf('## 5. 状态表'), j = L.indexOf('## 6. 关系表'); x.write('objects', L.slice(0, i).concat(L.slice(j)).join('\n')); }, 'n2');
    const r = runGates(dir, SCHEMA); const c = Object.fromEntries(r.gates.map((x) => [x.gate, x.fail.length]));
    const bad = r.gates.some((x) => x.fail.some((f) => /无产出|落点不可解|指回不可解/.test(f.msg)));
    const zero = ['G1', 'G3', 'G4', 'G6', 'G7'].every((g) => r.gates.find((x) => x.gate === g).fail.every((f) => f.file === 'objects.md' && f.line === 0));
    const okN2 = c.G1 === 1 && c.G3 === 1 && c.G4 === 1 && c.G6 === 1 && c.G7 === 1 && !bad && zero;
    if (okN2) { results.pass++; tally('N2'); console.log('  ✓ N2 状态表缺节 → 五门各一条依赖条 @ objects.md:0，无行级'); }
    else { results.fail.push({ case: 'N2', detail: JSON.stringify(c) }); console.log(`  ✗ N2 · ${JSON.stringify(c)} bad=${bad} zero=${zero}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // N4：动作表表头红 → 六门各 1 条全指 actions.md 动作表表头行（G7 不得假绿）
  {
    const dir = fixture((x) => x.write('actions', x.read('actions').replace('| 动作 | 作用对象 |', '| 动作 | 对象 |')), 'n4');
    const r = runGates(dir, SCHEMA); const c = Object.fromEntries(r.gates.map((x) => [x.gate, x.fail.length]));
    const all12 = ['G1', 'G3', 'G4', 'G5', 'G6', 'G7'].every((g) => { const f = r.gates.find((x) => x.gate === g).fail; return f.length === 1 && f[0].file === 'actions.md' && f[0].line === 12; });
    const okN4 = c.G2 === 0 && all12;
    if (okN4) { results.pass++; tally('N4'); console.log('  ✓ N4 动作表表头红 → 六门各 1 条 @ actions.md:12，G7 不假绿'); }
    else { results.fail.push({ case: 'N4', detail: JSON.stringify(c) }); console.log(`  ✗ N4 · ${JSON.stringify(c)} all12=${all12}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ① 同标题多节：另一节再出现「## N. 状态表」→ G1 red，报两处表头行；同节第二张表（toy 当前状态）不误伤
  {
    const dir = fixture(null, 'dupsec');
    const f = path.join(dir, 'objects.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').trimEnd() + '\n\n## 9. 状态表\n\n| 对象 | 状态 | 谁能改到这一状态 | 改完写回哪 | 能否回退 | 备注 |\n|---|---|---|---|---|---|\n| 询价 | 已取消 | 客户取消 | 本表 | — | v2 |\n');
    const r = runGates(dir, SCHEMA); const g1 = r.gates.find((x) => x.gate === 'G1');
    const okD = g1.status === 'red' && g1.fail.length === 1 && /重复定义/.test(g1.fail[0].msg) && /\d+ \/ \d+/.test(g1.fail[0].msg);
    if (okD) { results.pass++; tally('①dupsec'); console.log(`  ✓ ① 同标题多节 → G1「${g1.fail[0].msg}」@ ${g1.fail[0].line}`); }
    else { results.fail.push({ case: '①dupsec', detail: JSON.stringify(g1) }); console.log(`  ✗ ① · ${JSON.stringify(g1)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // toy 当前状态（同节第二张 2 列表）不误伤
  {
    const r = runGates(new URL('../../toy/', import.meta.url).pathname, SCHEMA); const g1 = r.gates.find((x) => x.gate === 'G1');
    const okT = !g1.fail.some((f) => /重复定义/.test(f.msg));
    if (okT) { results.pass++; tally('①toy'); console.log('  ✓ ① toy 同节「当前状态」表不判重复'); }
    else { results.fail.push({ case: '①toy', detail: JSON.stringify(g1.fail) }); console.log(`  ✗ ① toy · ${JSON.stringify(g1.fail)}`); }
  }

  // ② 零宽空单元格：G2 red；普通空格（a1e 形态：候选名两侧空格）仍 same
  {
    const dir = fixture((x) => x.write('objects', x.read('objects').replace('| 询价 | 新询价 | 客户发来（初始态） | 本表 | — |', '| 询价 | 新询价 | 客户发来（初始态） | \u200b | — |')), 'zw');
    const r = runGates(dir, SCHEMA); const g2 = r.gates.find((x) => x.gate === 'G2');
    const okZ = g2.status === 'red' && g2.fail.length === 1 && /列「改完写回哪」/.test(g2.fail[0].msg);
    if (okZ) { results.pass++; tally('②zw'); console.log(`  ✓ ② 零宽空格 → G2「${g2.fail[0].msg}」@ ${g2.fail[0].line}`); }
    else { results.fail.push({ case: '②zw', detail: JSON.stringify(g2) }); console.log(`  ✗ ② · ${JSON.stringify(g2)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
    const sp = fixture((x) => x.write('objects', x.read('objects').replace('| 询价 | 客户发来的一次报价请求 |', '|  询价   | 客户发来的一次报价请求 |')), 'sp');
    const r2 = runGates(sp, SCHEMA); const reds = r2.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    if (!reds.length) { results.pass++; tally('②sp'); console.log('  ✓ ② 普通空格 → 仍全绿（不误伤）'); }
    else { results.fail.push({ case: '②sp', detail: JSON.stringify(reds) }); console.log(`  ✗ ② 普通空格 · ${JSON.stringify(reds)}`); }
    fs.rmSync(sp, { recursive: true, force: true });
  }

  // ③ 效果列语法：改为/置为/设为/「把」/「/」/空格 全识别；合法写法绿，未知态 G4 红
  {
    const forms = ['状态改为已拒', '状态置为已拒', '状态设为已拒', '状态改已拒/写回 x', '把状态改已拒，写回 x', '状态 改已拒，写回 x'];
    let allGreen = true, bad = [];
    for (const f of forms) {
      const dir = fixture((x) => x.write('actions', x.read('actions').replace('| 拒 | 询价 | 可承诺工时小于需要工时 | 状态改已拒，写回 objects.md 状态表 |', `| 拒 | 询价 | 可承诺工时小于需要工时 | ${f.includes('写回') ? f : f + '，写回 objects.md 状态表'} |`)), 'g3');
      const r = runGates(dir, SCHEMA); const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
      if (reds.length) { allGreen = false; bad.push(`${f}→${reds.join(',')}`); }
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (allGreen) { results.pass++; tally('③forms'); console.log(`  ✓ ③ 六种合法写法 → 全绿（${forms.length} 例）`); }
    else { results.fail.push({ case: '③forms', detail: bad.join(' | ') }); console.log(`  ✗ ③ · ${bad.join(' | ')}`); }
    let ghostN = 1;
    for (const f of ['状态改为「幽灵态」', '状态置为幽灵态', '状态设为幽灵态']) {
      const dir = fixture((x) => x.write('actions', x.read('actions').replace('| 拒 | 询价 | 可承诺工时小于需要工时 | 状态改已拒，写回 objects.md 状态表 |', `| 拒 | 询价 | 可承诺工时小于需要工时 | ${f}，写回 objects.md 状态表 |`)), 'g4');
      const r = runGates(dir, SCHEMA); const g4 = r.gates.find((x) => x.gate === 'G4'); const g3 = r.gates.find((x) => x.gate === 'G3');
      const okG = g4.status === 'red' && g4.fail.some((x) => /幽灵态/.test(x.msg));
      if (okG) { results.pass++; tally(`③幽灵态-${ghostN++}`); console.log(`  ✓ ③ 「${f}」→ G4 幽灵态红`); }
      else { results.fail.push({ case: `③${f}`, detail: JSON.stringify({ g3: g3.fail, g4: g4.fail }) }); console.log(`  ✗ ③ ${f} · G3=${g3.fail.length} G4=${g4.fail.length}`); }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ④ 作用对象零宽：a4f（询价+U+200B）→ 绿；a4a（询价单）→ G4 一条（不连带「null·」）
  {
    const zw = fixture((x) => x.write('actions', x.read('actions').replace('| 登记 | 询价 | 收到新询价', '| 登记 | 询价\u200b | 收到新询价')), 'a4f');
    const rz = runGates(zw, SCHEMA); const redz = rz.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    if (!redz.length) { results.pass++; tally('④zw'); console.log('  ✓ ④ 作用对象含零宽 → 全绿'); }
    else { results.fail.push({ case: '④zw', detail: JSON.stringify(redz) }); console.log(`  ✗ ④ 零宽 · ${JSON.stringify(redz)}`); }
    fs.rmSync(zw, { recursive: true, force: true });
    const un = fixture((x) => x.write('actions', x.read('actions').replace('| 登记 | 询价 | 收到新询价', '| 登记 | 询价单 | 收到新询价')), 'a4a');
    const ru = runGates(un, SCHEMA); const g4 = ru.gates.find((x) => x.gate === 'G4');
    const okU = g4.status === 'red' && g4.fail.length === 1 && !/null·/.test(g4.fail[0].msg);
    if (okU) { results.pass++; tally('④un'); console.log(`  ✓ ④ 作用对象「询价单」→ G4 一条「${g4.fail[0].msg.slice(0, 30)}…」`); }
    else { results.fail.push({ case: '④un', detail: JSON.stringify(g4.fail) }); console.log(`  ✗ ④ · ${JSON.stringify(g4.fail)}`); }
    fs.rmSync(un, { recursive: true, force: true });
  }

  // ⑤ 非 init 空表：无 .fdeing-init.json 且候选表全占位 → G5 red；有标记（init 骨架）→ 绿
  // 样本自造：golden 四件，tables.json 九张表中落在四件的七张 + graph 元素行表的数据行全替为「—」（表头保留），与 a5e2 同形
  const toEmpty = (dir) => {
    const schema = JSON.parse(fs.readFileSync(new URL('../../handbook/schema/tables.json', import.meta.url), 'utf8'));
    for (const t of schema.tables) {
      const f = path.join(dir, t.file); if (!fs.existsSync(f)) continue; // 第五件缺省不判（golden 为四件样本）
      const L = fs.readFileSync(f, 'utf8').split('\n');
      const hit = L.findIndex((l) => l === `| ${t.columns.join(' | ')} |`);
      if (hit < 0) continue;
      let j = hit + 2; const keep = L.slice(0, j);
      while (j < L.length && L[j].startsWith('|')) j++;
      fs.writeFileSync(f, [...keep, `| ${t.columns.map(() => '—').join(' | ')} |`, ...L.slice(j)].join('\n'));
    }
    const g = path.join(dir, 'graph.md'); const gl = fs.readFileSync(g, 'utf8').split('\n');
    const ti = gl.findIndex((l) => l === '| 类 | 内容 | 指回 |');
    if (ti > 0) { let j = ti + 2; const keep = gl.slice(0, j); while (j < gl.length && gl[j].startsWith('|')) j++; fs.writeFileSync(g, [...keep, '| — | — | — |', ...gl.slice(j)].join('\n')); }
  };
  {
    const dir = fixture(null, 'empty'); toEmpty(dir);
    const r = runGates(dir, SCHEMA); const g5 = r.gates.find((x) => x.gate === 'G5'); const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    const okE = g5.status === 'red' && /空表非 init/.test(g5.fail[0]?.msg ?? '') && reds.length === 1;
    if (okE) { results.pass++; tally('⑤'); console.log(`  ✓ ⑤ 非 init 全占位 → G5「${g5.fail[0].msg}」`); }
    else { results.fail.push({ case: '⑤', detail: JSON.stringify(reds) + JSON.stringify(g5.fail) }); console.log(`  ✗ ⑤ · reds=${JSON.stringify(reds)} ${JSON.stringify(g5.fail)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    // 同一断言位双向：合法标记（profile 真能读 + at 合法时间戳，即 `init` 写出的形态）→ 全绿；伪造标记 → G5 仍红。
    // 「文件存在即豁免」是漏判：豁免文件就在被校验目录内，22 字节的 `{"profile":"whatever"}` 曾整条关掉 G5。
    const dir = fixture(null, 'inited'); toEmpty(dir);
    fs.writeFileSync(path.join(dir, '.fdeing-init.json'), JSON.stringify({ profile: PROFILE, at: new Date().toISOString() }, null, 2) + '\n');
    const r = runGates(dir, SCHEMA); const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    fs.rmSync(dir, { recursive: true, force: true });
    const dir2 = fixture(null, 'bogus'); toEmpty(dir2);
    fs.writeFileSync(path.join(dir2, '.fdeing-init.json'), '{"profile":"whatever"}\n');
    const r2 = runGates(dir2, SCHEMA); const g5b = r2.gates.find((x) => x.gate === 'G5');
    const bogusHeld = g5b.status === 'red' && /profile「whatever」/.test(g5b.fail[0]?.msg ?? '');
    fs.rmSync(dir2, { recursive: true, force: true });
    if (!reds.length && bogusHeld) { results.pass++; tally('⑤init'); console.log('  ✓ ⑤ 合法 .fdeing-init.json 全占位 → 全绿；伪造标记（profile 读不到）→ G5 仍红'); }
    else { results.fail.push({ case: '⑤init', detail: `合法标记红=${JSON.stringify(reds)} · 伪造标记 G5=${g5b.status} ${JSON.stringify(g5b.fail)}` }); console.log(`  ✗ ⑤ init · 合法标记红=${JSON.stringify(reds)} · 伪造标记 G5=${g5b.status}`); }
  }

  // ⑥⑦ 指回/落点不在域或指向不存在节 → 本门一条，不崩（修前 TypeError）
  {
    const cases = [
      ['G6', 'graph', 'objects#对象候选表/询价', 'graph#元素行表/询价', 'g6h'],
      ['G6', 'graph', 'objects#对象候选表/询价', 'objects#反例/x', 'g6i'],
      ['G6', 'graph', 'objects#对象候选表/询价', 'verify#观测表/1', 'g6j'],
      ['G7', 'verify', '`actions#动作表/接`', '`verify#能力问题清单/6`', 'g7c'],
      ['G7', 'verify', '`actions#动作表/接`', '`objects#不存在/x`', 'g7d'],
      ['G7', 'verify', '| 6 | 同类询价上月成交均价是多少 | 你 | 否 |', '| 6 | 同类询价上月成交均价是多少 | \u200b | 否 |', 'g7a'],
    ];
    for (const [g, f, from, to, tag] of cases) {
      const dir = fixture((x) => x.write(f, x.read(f).replace(from, to)), tag);
      const r = runGates(dir, SCHEMA); const gate = r.gates.find((x) => x.gate === g);
      const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
      // g7a：零宽谁问 → 剥后为空 → G7「谁问为空」（同格 G2 也红，连带合理）；其余：一条「不在域」单门
      const okR = tag === 'g7a'
        ? gate.status === 'red' && gate.fail.some((x) => /谁问.*为空/.test(x.msg)) && reds.includes('G2')
        : gate.status === 'red' && gate.fail.length === 1 && /不在域/.test(gate.fail[0].msg) && reds.length === 1;
      if (okR) { results.pass++; tally(tag); console.log(`  ✓ ${g} ${tag} 「${to}」→ ${g} 一条「不在域」`); }
      else { results.fail.push({ case: `${g}${tag}`, detail: JSON.stringify(reds) + JSON.stringify(gate.fail) }); console.log(`  ✗ ${g} ${tag} · ${JSON.stringify(reds)} ${JSON.stringify(gate.fail.map((x) => x.msg.slice(0, 30)))}`); }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // R-1：效果列显式对象不在候选表 → G4 红（修前静默回落到作用对象 m 再被 stateKeys 放过）
  {
    const dir = fixture((x) => x.write('actions', x.read('actions').replace('状态改已拒，写回 objects.md 状态表', '询价单的状态改已拒，写回 objects.md 状态表')), 'robj');
    const r = runGates(dir, SCHEMA); const g4 = r.gates.find((x) => x.gate === 'G4'); const reds = r.gates.filter((x) => x.status === 'red').map((x) => x.gate);
    const okR = g4.status === 'red' && g4.fail.length === 1 && /效果列对象「询价单」不在对象候选表/.test(g4.fail[0].msg) && reds.length === 1;
    if (okR) { results.pass++; tally('R-1'); console.log(`  ✓ R-1 效果列对象「询价单」→ G4「${g4.fail[0].msg}」`); }
    else { results.fail.push({ case: 'R-1', detail: JSON.stringify(reds) + JSON.stringify(g4.fail) }); console.log(`  ✗ R-1 · ${JSON.stringify(reds)} ${JSON.stringify(g4.fail)}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // cover / regress：基线 Q ≠ ∅
  const green = runGates(GOLDEN, SCHEMA);
  const Q = coverageSet(green.L.get('verify.questions'));
  const less = fixture((x) => x.write('verify', x.read('verify').replace('| 2 | 判它的依据是哪两个数 | 你 | 是 |', '| 2 | 判它的依据是哪两个数 | 你 | 否 |')), 'regress');
  const rLess = runGates(less, SCHEMA);
  const vReg = judgeVerdict(rLess.gates, Q, coverageSet(rLess.L.get('verify.questions')));
  if (vReg.v === 'regress' && vReg.regressed.includes('2')) { results.pass++; tally('regress'); console.log('  ✓ cover/regress · 删问题 2 → regress [2]'); }
  else { results.fail.push({ case: 'regress', detail: `期望 regress [2]，实得 ${JSON.stringify(vReg)}` }); console.log(`  ✗ regress · ${JSON.stringify(vReg)}`); }
  fs.rmSync(less, { recursive: true, force: true });
  const vCover = judgeVerdict(rLess.gates, coverageSet(rLess.L.get('verify.questions')), Q);
  if (vCover.v === 'cover') { results.pass++; tally('cover'); console.log('  ✓ cover/regress · 补回问题 2 → cover'); }
  else { results.fail.push({ case: 'cover', detail: `期望 cover，实得 ${JSON.stringify(vCover)}` }); console.log(`  ✗ cover · ${JSON.stringify(vCover)}`); }

  // 第五件 bots：golden + bots.md。四例：合法全绿 · 判据一（作用对象不在候选表）· 判据二（动作不在动作表）· 交接引用不存在。各只红 bots 一条，七门不连带
  const BOTS_OK = ['# bots', '', '## 2. bot 表', '', '| bot_id | 作用对象 | 动作集合 | 权限面（谁有权批） | 责任人 | 越界谁拦 |', '|---|---|---|---|---|---|',
    '| 询价.接单 | 询价 | 接 · 议价 | 你 | 你 | 门禁 |', '', '## 3. 交接表', '', '| bot_id | 上游 | 下游 |', '|---|---|---|', '| 询价.接单 | 无 | 无 |', ''].join('\n');
  const botsCases = [
    ['bots-ok', BOTS_OK, null],
    ['bots-target-unknown', BOTS_OK.replace('| 询价.接单 | 询价 |', '| 询价.接单 | 报价单 |'), /作用对象「报价单」不在对象候选表/],
    ['bots-action-unknown', BOTS_OK.replace('| 接 · 议价 |', '| 接 · 排产 |'), /动作「排产」不在动作表/],
    ['bots-handoff-dangling', BOTS_OK.replace('| 询价.接单 | 无 | 无 |', '| 询价.接单 | 无 | 询价.归档 |'), /下游「询价.归档」不在 bot 表/],
  ];
  for (const [name, content, wantRed] of botsCases) {
    const dir = fixture(null, name);
    fs.writeFileSync(path.join(dir, 'bots.md'), content);
    const r = runGates(dir, SCHEMA);
    const b = r.gates.find((x) => x.gate === 'bots');
    const sevenRed = r.gates.filter((x) => x.gate !== 'bots' && x.status === 'red').map((x) => x.gate);
    const ok = wantRed ? b.status === 'red' && b.fail.length === 1 && wantRed.test(b.fail[0].msg) && !sevenRed.length : b.status === 'green' && !b.fail.length && !sevenRed.length;
    if (ok) { results.pass++; tally(name); console.log(`  ✓ ${name} · bots ${wantRed ? '红「' + b.fail[0].msg + '」' : '绿'} · 七门不连带`); }
    else { results.fail.push({ case: name, detail: JSON.stringify(r.gates.map((x) => [x.gate, x.status, x.fail.map((f) => f.msg)])) }); console.log(`  ✗ ${name} · ${JSON.stringify(r.gates.map((x) => [x.gate, x.status]))}`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // 缺件：golden 无 bots.md → bots 恒绿（缺件不判，与七门缺件判红不同）
  {
    const r = runGates(GOLDEN, SCHEMA); const b = r.gates.find((x) => x.gate === 'bots');
    if (b.status === 'green' && !b.fail.length) { results.pass++; tally('bots-missing'); console.log('  ✓ bots-missing · golden 无 bots.md → bots 绿（缺件不判）'); }
    else { results.fail.push({ case: 'bots-missing', detail: JSON.stringify(b) }); console.log(`  ✗ bots-missing · ${JSON.stringify(b)}`); }
  }

  // 条数闸：键集合须与外部清单完全相等（缺一个 / 多一个都红）+ 判据正本 GATES 每条须被覆盖。
  const missing = EXPECTED.filter((k) => !ran.includes(k));
  const extra = ran.filter((k) => !EXPECTED.includes(k));
  const uncovered = GATES.map(([id]) => id).filter((id) => !ran.includes(id));
  if (missing.length || extra.length || uncovered.length || ran.length !== EXPECTED.length) {
    const msg = `断言键集合不符：期望 ${EXPECTED.length} 条实得 ${ran.length} 条` +
      (missing.length ? `（缺 ${missing.join('、')}）` : '') + (extra.length ? `（多 ${extra.join('、')}）` : '') +
      (uncovered.length ? `（判据正本 GATES 未覆盖：${uncovered.join('、')}）` : '');
    results.fail.push({ case: 'count', detail: msg }); console.log(`  ✗ ${msg}`);
  }

  console.log(`selftest check-ontology · ${results.pass} 过 / ${results.fail.length} 败`);
  return results.fail.length ? 1 : 0;
}

export function selftest() { return runSelftest(); }

// 入口 --selftest：六模式各一例 + 三退出码各一例。样本在 os.tmpdir()，跑完即删。
// 用子进程跑 fdeing.mjs，断言退出码与关键输出。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SELFTEST_KEYS } from './version.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'fdeing.mjs');
const REPO = path.resolve(HERE, '..', '..');
const TPL = path.join(REPO, 'templates', 'profile.md');
const GOLDEN = path.join(REPO, 'toy', 'golden');
const BANNER = '结构通过 ≠ 语义通过';

const run = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: cwd ?? REPO });

/** 断言清单（外部锚点，在 `tools/lib/version.mjs`）：期望通过数 = 清单长度，不写死数字。
 *  ok(key, …) 传**真实键**（不是位置标签）：实跑键集合须与清单**完全相等**——缺键（删断言）/ 多键（删清单项或插入假断言）都红。
 *  清单与断言分居两个文件，「清单项 + 断言」同文件一起删的同步削法不再成立。 */
const EXPECTED = SELFTEST_KEYS.cli;

export function runSelftest() {
  let pass = 0; const fails = [];
  const ran = [];
  const ok = (key, cond, label, detail) => { ran.push(key); if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fails.push(`${label}：${detail}`); console.log(`  ✗ ${label} · ${detail}`); } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-cli-'));
  const init = path.join(tmp, 'init');
  const REPORT = path.join(tmp, 'report.json'); // 报告落 root 外：--out 落 --root 内一律拒写（守卫见下）

  // init → rc 0，四件
  let r = run(['init', '--profile', TPL, '--out', init]);
  const made = ['objects', 'actions', 'graph', 'verify'].filter((k) => fs.existsSync(path.join(init, `${k}.md`)));
  ok('init', r.status === 0 && made.length === 4, 'init · rc=0 且四件生成', `rc=${r.status} 件=${made.join(',')} ${r.stderr.slice(0, 120)}`);

  // check（空表只判结构）→ rc 0；同一断言位反向：--out 落 --root 内 → rc=1 报「拒写」且正本字节不变
  r = run(['check', '--root', init, '--out', REPORT, '--state-dir', path.join(tmp, 'state')]);
  const before = fs.readFileSync(path.join(init, 'objects.md'), 'utf8');
  const guard = run(['check', '--root', init, '--out', path.join(init, 'objects.md'), '--state-dir', path.join(tmp, 'state')]);
  const after = fs.readFileSync(path.join(init, 'objects.md'), 'utf8');
  const guarded = guard.status === 1 && /拒写/.test(guard.stdout + guard.stderr) && after === before;
  ok('check-rc0', r.status === 0 && guarded, 'check · 空骨架 rc=0；--out 落 --root 内 → rc=1 报「拒写」且 objects.md 不变', `rc=${r.status} 守卫rc=${guard.status} 正本变=${after !== before}\n${r.stdout}${r.stderr}`);
  // out-symlink：--out 字面在 root 外、但本身是指向 root 内正本的符号链接 → 仍须拒写（守卫只看祖先目录的 inode 时会放行，writeFileSync 顺着链接覆写被量文件）
  const link = path.join(tmp, 'evil.json');
  fs.symlinkSync(path.join(init, 'verify.md'), link);
  const beforeLink = fs.readFileSync(path.join(init, 'verify.md'), 'utf8');
  const viaLink = run(['check', '--root', init, '--out', link, '--state-dir', path.join(tmp, 'state')]);
  const afterLink = fs.readFileSync(path.join(init, 'verify.md'), 'utf8');
  ok('out-symlink', viaLink.status === 1 && /拒写/.test(viaLink.stdout + viaLink.stderr) && afterLink === beforeLink, 'check · --out 为指向 --root 内正本的符号链接 → rc=1 报「拒写」且正本不变', `rc=${viaLink.status} 正本变=${afterLink !== beforeLink}\n${viaLink.stdout}${viaLink.stderr}`);

  // 以下四条是回归用例实测出的洞：守卫 rc=0 且文件真落 root 内。每条以「root 内正本字节不变」为准，不只看 rc。
  // ancestor-symlink：--out 本身不是链接、字面在 root 外，但祖先目录是指向 root **子目录**的链接。
  //   改前 underRoot 从字面 dirname 上溯：stat 穿透一跳拿到目标 inode，下一轮却回字面父目录，解析后父链 sub → root 从未被走。
  const sub = path.join(init, 'sub'); fs.mkdirSync(sub);
  const lnDir = path.join(tmp, 'ln-sub'); fs.symlinkSync(sub, lnDir);
  const marker = path.join(sub, 'marker.txt'); fs.writeFileSync(marker, 'x');
  const viaDir = run(['check', '--root', init, '--out', path.join(lnDir, 'report.json'), '--state-dir', path.join(tmp, 'state')]);
  const leaked = fs.existsSync(path.join(sub, 'report.json'));
  ok('ancestor-symlink', viaDir.status === 1 && /拒写/.test(viaDir.stdout + viaDir.stderr) && !leaked, 'check · 祖先目录为指向 --root 子目录的链接 → rc=1 报「拒写」且 root 内零新增', `rc=${viaDir.status} 泄入=${leaked}\n${viaDir.stdout}${viaDir.stderr}`);
  // export-symlink：export 曾内联一份只查祖先 inode 的旧守卫、无 lstat 分支——--out 为指向 root 正本的文件链接 → 覆写而 rc=0。
  const expLink = path.join(tmp, 'exp-link'); fs.symlinkSync(path.join(init, 'verify.md'), expLink);
  const vBefore = fs.readFileSync(path.join(init, 'verify.md'), 'utf8');
  const viaExp = run(['export', '--root', init, '--out', expLink]);
  const vAfter = fs.readFileSync(path.join(init, 'verify.md'), 'utf8');
  ok('export-symlink', viaExp.status === 1 && /拒写/.test(viaExp.stdout + viaExp.stderr) && vAfter === vBefore, 'export · --out 为指向 --root 内正本的符号链接 → rc=1 报「拒写」且正本不变', `rc=${viaExp.status} 正本变=${vAfter !== vBefore}\n${viaExp.stdout}${viaExp.stderr}`);
  // watch-file-symlink：state-dir 目录本身在 root 外，但目录内 window.json 是指向 root 正本的链接——watch 此前只守目录本身。
  const stEvil = path.join(tmp, 'state-evil'); fs.mkdirSync(stEvil, { recursive: true });
  fs.symlinkSync(path.join(init, 'graph.md'), path.join(stEvil, 'window.json'));
  const gBefore = fs.readFileSync(path.join(init, 'graph.md'), 'utf8');
  const viaWatch = run(['watch', '--root', init, '--logs', path.join(init, 'logs'), '--state-dir', stEvil, '--once']);
  const gAfter = fs.readFileSync(path.join(init, 'graph.md'), 'utf8');
  ok('watch-file-symlink', viaWatch.status === 1 && /拒写/.test(viaWatch.stdout + viaWatch.stderr) && gAfter === gBefore, 'watch · state-dir 内 window.json 为指向 --root 正本的链接 → rc=1 报「拒写」且正本不变', `rc=${viaWatch.status} 正本变=${gAfter !== gBefore}\n${viaWatch.stdout}${viaWatch.stderr}`);
  // state-reports-symlink：check 不传 --out 时报告落 <state-dir>/reports/——该目录为指向 root 子目录的链接 → 报告泄入 root。
  const stRpt = path.join(tmp, 'state-rpt'); fs.mkdirSync(stRpt, { recursive: true });
  fs.symlinkSync(sub, path.join(stRpt, 'reports'));
  const viaRpt = run(['check', '--root', init, '--state-dir', stRpt]);
  const rptBefore = fs.readdirSync(sub).sort().join(',');
  ok('state-reports-symlink', viaRpt.status === 1 && /拒写/.test(viaRpt.stdout + viaRpt.stderr) && fs.readdirSync(sub).sort().join(',') === rptBefore, 'check · <state-dir>/reports 为指向 --root 子目录的链接 → rc=1 报「拒写」且子目录零新增', `rc=${viaRpt.status} 子目录=${fs.readdirSync(sub).sort().join(',')}\n${viaRpt.stdout}${viaRpt.stderr}`);
  const hasBanner = fs.existsSync(REPORT) && JSON.parse(fs.readFileSync(REPORT, 'utf8')).banner === BANNER;
  ok('check-banner', hasBanner, 'check · 报告首字段 banner', `report.json=${fs.existsSync(REPORT)}`);

  // next → rc 0，≤15 行
  r = run(['next', '--root', init, '--state-dir', path.join(tmp, 'state')]);
  const nLines = r.stdout.trim().split('\n').filter(Boolean);
  ok('next', r.status === 0 && nLines.length <= 15, 'next · rc=0 且 ≤15 行', `rc=${r.status} 行=${nLines.length}`);

  // watch --once（toy 日志）→ rc 0，R1=1.0
  r = run(['watch', '--root', path.join(REPO, 'toy'), '--once', '--state-dir', path.join(tmp, 'state-toy')]);
  ok('watch-once', r.status === 0 && /R1=1\.000/.test(r.stdout), 'watch --once · toy rc=0 且 R1=1.000', `rc=${r.status}\n${r.stdout}`);
  const noStateInToy = !fs.existsSync(path.join(REPO, 'toy', '.fdeing'));
  ok('watch-no-state', noStateInToy, 'watch --root toy · 运行态不写进 toy/', `toy/.fdeing 存在=${!noStateInToy}`);

  // verify（同输入）→ rc 0
  r = run(['verify', '--report', REPORT, '--root', init]);
  ok('verify', r.status === 0, 'verify · 同报告同本体 rc=0', `rc=${r.status}\n${r.stdout}${r.stderr}`);

  // 裁定 1：占位行（全 —）G7 绿已在 check 覆盖；真问题行「答得出吗=未测」但「谁问=—」→ G7 红
  const q = path.join(tmp, 'q'); fs.cpSync(init, q, { recursive: true });
  const vf = path.join(q, 'verify.md'); const vl = fs.readFileSync(vf, 'utf8').split('\n');
  const vi = vl.findIndex((l) => l.startsWith('| # | 问题 | 谁问 | 答得出吗 | 落点 | 谁执行 |'));
  if (vi > 0 && /^\| — /.test(vl[vi + 2] ?? '')) { vl[vi + 2] = '| 1 | 这一单该接吗 | — | 未测 | — | 人读 |'; fs.writeFileSync(vf, vl.join('\n')); }
  r = run(['check', '--root', q, '--state-dir', path.join(tmp, 'state-q'), '--out', path.join(tmp, 'q.json')]);
  ok('裁定1', r.status === 1 && /G7 问题有落点 · verify\.md:\d+ · 问题 1「谁问」为空/.test(r.stdout), '裁定 1 · 真问题行「谁问=—」→ G7 红（「未测」不构成占位行）', `rc=${r.status}\n${r.stdout}`);
  fs.rmSync(q, { recursive: true, force: true });

  // M3：常驻 watch 跑两 tick 后 SIGINT → window.json.watermarks 有值、exit 0、无孤儿
  {
    const d = path.join(tmp, 'live'); fs.cpSync(path.join(REPO, 'toy'), d, { recursive: true });
    const st = path.join(tmp, 'st-live');
    // 用 spawnSync 起一个「驱动」子进程：它 spawn watch、追加行、延时后 SIGINT，再把 exit 信息打到 stdout——避免 async
    const driver = `
      const {spawn}=require('child_process'),fs=require('fs');
      const p=spawn(process.execPath,[${JSON.stringify(CLI)},'watch','--root',${JSON.stringify(d)},'--state-dir',${JSON.stringify(st)},'--interval','200ms'],{stdio:['ignore','pipe','pipe']});
      let out='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>out+=x);
      setTimeout(()=>fs.appendFileSync(${JSON.stringify(path.join(d, 'logs', '2026-11.md'))},String.fromCharCode(10)+'**2026-11-25** · I-001 议价中 → 已接'+String.fromCharCode(10)+'10:00 · 你 · 依据 报价 25000'+String.fromCharCode(10)),450);
      setTimeout(()=>p.kill('SIGINT'),1100);
      p.on('exit',(code,sig)=>{process.stdout.write(JSON.stringify({code,sig,out}));});
    `;
    const dr = spawnSync(process.execPath, ['-e', driver], { encoding: 'utf8', timeout: 8000, cwd: REPO });
    const parsed = dr.stdout.trim() ? JSON.parse(dr.stdout.trim().split('\n').pop()) : {};
    const { code: exCode, sig: exSig, out } = parsed;
    const exited = { code: exCode, sig: exSig };
    const w = JSON.parse(fs.readFileSync(path.join(st, 'window.json'), 'utf8'));
    const evLines = fs.readFileSync(path.join(st, 'events.jsonl'), 'utf8').trim().split('\n').length;
    const ticks = (out.match(/tick · 新增事件/g) ?? []).length;
    const okLive = exited.code === 0 && ticks >= 3 && w.watermarks['2026-11.md'] === 19 && evLines === 4 && !fs.existsSync(path.join(d, '.fdeing'));
    ok('M3', okLive, 'M3 常驻 watch · ≥3 tick + 追加后 +1 + SIGINT exit 0 + 水位 19 + events 4 + 不写 root', `exit=${JSON.stringify(exited)} ticks=${ticks} wm=${JSON.stringify(w.watermarks)} ev=${evLines}\n${out.slice(-300)}`);
  }

  // W5：next 定义期 13 条 + 运行期 8 条 → 恰 14 行（2 + 6 + 6），两段各有折叠行
  {
    const w5 = path.join(tmp, 'w5'); fs.cpSync(path.join(REPO, 'toy'), w5, { recursive: true });
    const log = path.join(w5, 'logs', '2026-11.md');
    fs.writeFileSync(log, Array.from({ length: 4 }, (_, i) => `**2026-11-2${i}** · I-001 评估中 → 已失联\n10:00 · 系统 · 依据 x\n\n`).join('')); // 8 红 → 运行期超 6 触发折叠
    const st5 = path.join(tmp, 'st-w5');
    run(['watch', '--root', w5, '--once', '--state-dir', st5]);
    r = run(['next', '--root', w5, '--state-dir', st5]);
    const n = r.stdout.trim().split('\n').filter(Boolean);
    const okW5 = r.status === 1 && n.length === 14 && /…定义期另/.test(r.stdout) && /…运行期另/.test(r.stdout);
    ok('W5', okW5, 'W5 next · 定义期 13 + 运行期 8 → 14 行（2+6+6）两段各折叠 · rc=1（gates_fail 出口契约）', `rc=${r.status} 行=${n.length}\n${r.stdout}`);
    fs.rmSync(w5, { recursive: true, force: true }); fs.rmSync(st5, { recursive: true, force: true });
  }

  // D3a：--state-dir 进仓（非 .fdeing）→ 三模式 rc=2 且不落目录；.fdeing / /tmp 放行
  // 守卫无 .git 时以脚本所在仓根兜底（state-dir.mjs SCRIPT_REPO），git archive 副本里同样生效，不留 skip 档
  {
    const bad = path.join(REPO, 'rt-probe');
    for (const m of ['check', 'next', 'watch']) {
      const args = m === 'watch' ? ['watch', '--root', path.join(REPO, 'toy', 'golden'), '--once', '--state-dir', bad] : [m, '--root', path.join(REPO, 'toy', 'golden'), '--state-dir', bad];
      r = run(args);
      ok(`D3a-${m}`, r.status === 2 && !fs.existsSync(bad) && /在仓内/.test(r.stderr), `D3a ${m} --state-dir <repo>/runtime → rc=2 不落目录`, `rc=${r.status} exists=${fs.existsSync(bad)} ${r.stderr.slice(0, 100)}`);
      if (fs.existsSync(bad)) fs.rmSync(bad, { recursive: true, force: true });
    }
    const co = spawnSync(process.execPath, [path.join(HERE, '..', 'check-ontology.mjs'), '--root', path.join(REPO, 'toy', 'golden'), '--state-dir', bad], { encoding: 'utf8', cwd: REPO });
    ok('D3a-direct', co.status === 2 && !fs.existsSync(bad), 'D3a check-ontology 直调 → rc=2', `rc=${co.status}`);
    r = run(['watch', '--root', path.join(REPO, 'toy'), '--once', '--state-dir', path.join(tmp, 'ok-st')]);
    ok('D3a-tmp', r.status === 0 && fs.existsSync(path.join(tmp, 'ok-st', 'window.json')), 'D3a --state-dir /tmp → 放行', `rc=${r.status}`);
    r = run(['check', '--root', path.join(REPO, 'toy', 'golden'), '--state-dir', path.join(REPO, '.fdeing', 'selftest-probe'), '--out', path.join(tmp, 'r.json')]);
    ok('D3a-fdeing', r.status === 0 && !fs.existsSync(path.join(REPO, 'rt-probe')), 'D3a --state-dir <repo>/.fdeing/sub → 放行', `rc=${r.status}`);
    fs.rmSync(path.join(REPO, '.fdeing', 'selftest-probe'), { recursive: true, force: true });
  }

  // 三退出码：0（上面）/ 1（gates 红）/ 2（缺 flag）
  r = run(['check', '--root', path.join(REPO, 'toy'), '--state-dir', path.join(tmp, 'state')]);
  ok('rc1', r.status === 1, '退出码 1 · gates 红', `rc=${r.status}`);
  r = run(['check']);
  ok('rc2-root', r.status === 2, '退出码 2 · 缺 --root', `rc=${r.status} · ${r.stderr.split('\n')[0]}`);
  r = run(['check', '--root', init, '--bogus', 'x']);
  ok('rc2-flag', r.status === 2, '退出码 2 · 未知 flag', `rc=${r.status}`);
  r = run(['frobnicate']);
  ok('rc2-mode', r.status === 2, '退出码 2 · 未知 mode', `rc=${r.status}`);

  // verify 反向：改报告一个字段 → rc 1
  const rep = JSON.parse(fs.readFileSync(REPORT, 'utf8'));
  rep.gates[0].status = 'red'; rep.gates[0].fail = [{ file: 'objects.md', line: 1, msg: '篡改' }];
  const tampered = path.join(tmp, 'tampered.json'); fs.writeFileSync(tampered, JSON.stringify(rep));
  r = run(['verify', '--report', tampered, '--root', init]);
  ok('verify-tamper', r.status === 1, 'verify · 篡改 gates → rc=1', `rc=${r.status}\n${r.stdout}`);
  // 裁定 7：verify --root 必填
  r = run(['verify', '--report', REPORT]);
  ok('verify-no-root', r.status === 2, 'verify · 缺 --root → rc=2', `rc=${r.status}`);
  // 裁定 2：at/nonce 不比 → rc=0；target null 不跳过 → rc=1
  const idn = JSON.parse(fs.readFileSync(REPORT, 'utf8')); idn.at = '2020-01-01T00:00:00.000Z'; idn.nonce = 'x';
  const fIdn = path.join(tmp, 'idn.json'); fs.writeFileSync(fIdn, JSON.stringify(idn));
  r = run(['verify', '--report', fIdn, '--root', init]); ok('verify-at-nonce', r.status === 0, 'verify · 只改 at/nonce → rc=0（不比）', `rc=${r.status} ${r.stdout}`);
  const tnull = JSON.parse(fs.readFileSync(REPORT, 'utf8')); tnull.target.graph = null;
  const fNull = path.join(tmp, 'null.json'); fs.writeFileSync(fNull, JSON.stringify(tnull));
  r = run(['verify', '--report', fNull, '--root', init]); ok('verify-target-null', r.status === 1 && /target\.graph/.test(r.stdout), 'verify · target.graph=null → rc=1（不跳过）', `rc=${r.status} ${r.stdout}`);
  // N3：baseline 不可读 → rc=1 + baseline.unreadable，无 stack（不传坏路径给 checkOnce）
  const nb = JSON.parse(fs.readFileSync(REPORT, 'utf8')); nb.baseline = { path: '/tmp/__nope__.json', sha256: 'a'.repeat(64) };
  const fNb = path.join(tmp, 'nb.json'); fs.writeFileSync(fNb, JSON.stringify(nb));
  r = run(['verify', '--report', fNb, '--root', init]);
  ok('N3-unreadable', r.status === 1 && /baseline\.unreadable/.test(r.stdout) && !/at \w+\./.test(r.stderr) && !/ENOENT/.test(r.stderr), 'N3 · baseline 不可读 → rc=1 + baseline.unreadable，无 stack', `rc=${r.status} ${r.stdout} ${r.stderr.slice(0, 200)}`);
  // baseline 非法 JSON 同口径
  const badj = path.join(tmp, 'bad.json'); fs.writeFileSync(badj, 'not json');
  const nb2 = JSON.parse(fs.readFileSync(REPORT, 'utf8')); nb2.baseline = { path: badj, sha256: 'a'.repeat(64) };
  const fNb2 = path.join(tmp, 'nb2.json'); fs.writeFileSync(fNb2, JSON.stringify(nb2));
  r = run(['verify', '--report', fNb2, '--root', init]);
  ok('N3-badjson', r.status === 1 && /baseline\.unreadable/.test(r.stdout) && !/SyntaxError|ENOENT/.test(r.stderr), 'N3 · baseline 非法 JSON → rc=1 + baseline.unreadable，无 stack', `rc=${r.status} ${r.stderr.slice(0, 200)}`);

  // export ①：golden 无 bots.md → rc=0，可解析，bots 为空数组（不是报错）
  r = run(['export', '--root', GOLDEN, '--now', '2026-01-01T00:00:00Z']);
  let eg = null; try { eg = JSON.parse(r.stdout); } catch { /* 下面判 */ }
  ok('export1', r.status === 0 && !!eg && Array.isArray(eg.bots) && eg.bots.length === 0, 'export ① · golden 无 bots.md → rc=0 且 bots=[]', `rc=${r.status} ${r.stderr.slice(0, 120)}`);

  // export ②：golden 加 bots（tmp 内拼 fixture，不入仓）→ 引用完整：bots.object ∈ objects[].id；handoffs from/to ∈ bot_id
  {
    const gb = path.join(tmp, 'golden-bots'); fs.cpSync(GOLDEN, gb, { recursive: true });
    fs.writeFileSync(path.join(gb, 'bots.md'), [
      '# golden bots', '', '## 2. bot 表', '',
      '| bot_id | 作用对象 | 动作集合 | 权限面（谁有权批） | 责任人 | 越界谁拦 |', '|---|---|---|---|---|---|',
      '| 询价.接单 | 询价 | 接 · 议价 | 销售主管 | 销售 | 门禁：未议价即接拒 |',
      '| 询价.拒单 | 询价 | 拒 | 销售主管 | 销售 | 门禁：无理由即拒拒 |',
      '| 客户.转合作 | 客户 | 转已合作 | 销售主管 | 销售 | 门禁：未成交即转拒 |',
      '| 排期.释放 | 排期 | 释放 | 排期员 | 排期 | 门禁：无占用即释放拒 |',
      '', '## 3. 交接表', '',
      '| bot_id | 上游 | 下游 |', '|---|---|---|',
      '| 询价.接单 | 无 | 询价.拒单 · 客户.转合作 |',
      '| 询价.拒单 | 询价.接单 | 无 |',
      '| 客户.转合作 | 询价.接单 | 排期.释放 |',
      '| 排期.释放 | 客户.转合作 | 无 |', '',
    ].join('\n'));
    r = run(['export', '--root', gb, '--now', '2026-01-01T00:00:00Z']);
    let eo = null; try { eo = JSON.parse(r.stdout); } catch { /* 下面判 */ }
    const bad = [];
    if (eo) {
      const ids = new Set(eo.objects.map((x) => x.id)), bids = new Set(eo.bots.map((b) => b.bot_id));
      for (const b of eo.bots) if (!ids.has(b.object)) bad.push(`bots「${b.bot_id}」object「${b.object}」∉ objects[].id`);
      for (const h of eo.handoffs) { if (!bids.has(h.from)) bad.push(`handoff from「${h.from}」∉ bot_id`); if (!bids.has(h.to)) bad.push(`handoff to「${h.to}」∉ bot_id`); }
      if (eo.handoffs.length !== 3) bad.push(`handoffs 应 3 条（只从下游出边）实 ${eo.handoffs.length}`);
    }
    ok('export2', r.status === 0 && !!eo && bad.length === 0, 'export ② · golden 加 bots → 引用完整（bots.object ∈ objects[].id · handoffs from/to ∈ bot_id）', `rc=${r.status} ${bad.join('；') || r.stderr.slice(0, 120)}`);
  }

  // export ③：确定性：同 root 同 --now 导两次 → 字节相同
  {
    const a1 = run(['export', '--root', GOLDEN, '--now', '2026-01-01T00:00:00Z']).stdout;
    const a2 = run(['export', '--root', GOLDEN, '--now', '2026-01-01T00:00:00Z']).stdout;
    ok('export3', a1 === a2 && a1.length > 0, 'export ③ · 同 root 同 --now 导两次字节相同', `len ${a1.length}/${a2.length}`);
  }

  // export ④：同节重复定义（locateTables issue=duplicate 且 found=true）→ rc=1 不出半份，报「重复定义」
  {
    const dup = path.join(tmp, 'golden-dup'); fs.cpSync(GOLDEN, dup, { recursive: true });
    fs.appendFileSync(path.join(dup, 'actions.md'), '\n## 2. 动作表\n\n| 动作 | 作用对象 | when | 效果（改什么并写回哪） | 谁有权批 | 出错谁兜 |\n|---|---|---|---|---|---|\n| 假动作 | 询价 | 假条件 | 假效果 | 你 | 你 |\n');
    r = run(['export', '--root', dup, '--now', '2026-01-01T00:00:00Z']);
    ok('export4', r.status === 1 && /重复定义/.test(r.stdout + r.stderr) && !r.stdout.trim().startsWith('{'), 'export ④ · 同节重复定义 → rc=1 报「重复定义」不出半份', `rc=${r.status} ${(r.stdout + r.stderr).slice(0, 120)}`);
  }

  // export ⑤：--out 落在本体根内 → rc=1 报「拒写」，正本 objects.md 字节不变；--out 落仓外仍 rc=0
  {
    const g5 = path.join(tmp, 'golden-ro'); fs.cpSync(GOLDEN, g5, { recursive: true });
    const before = fs.readFileSync(path.join(g5, 'objects.md'), 'utf8');
    r = run(['export', '--root', g5, '--now', '2026-01-01T00:00:00Z', '--out', path.join(g5, 'objects.md')]);
    const after = fs.readFileSync(path.join(g5, 'objects.md'), 'utf8');
    const refused = r.status === 1 && /拒写/.test(r.stdout + r.stderr) && after === before;
    const r2 = run(['export', '--root', g5, '--now', '2026-01-01T00:00:00Z', '--out', path.join(tmp, 'ro-out.json')]);
    ok('export5', refused && r2.status === 0 && fs.existsSync(path.join(tmp, 'ro-out.json')), 'export ⑤ · --out 进本体根 → rc=1 报「拒写」且 objects.md 不变；仓外仍 rc=0', `rc=${r.status} 正本变=${after !== before} 仓外rc=${r2.status} ${(r.stderr || r2.stderr).slice(0, 120)}`);

    // ⑤ 别名三条：拒写判定按 inode 比对（封 symlink · /tmp 别名 · 大小写 · 子目录），每条断言 rc=1 报「拒写」且正本 objects.md 字节不变
    const snap = () => fs.readFileSync(path.join(g5, 'objects.md'), 'utf8');
    const refuseProbe = (key, label, rootArg, outArg) => {
      const b = snap();
      const p = run(['export', '--root', rootArg, '--now', '2026-01-01T00:00:00Z', '--out', outArg]);
      const a = snap();
      ok(key, p.status === 1 && /拒写/.test(p.stdout + p.stderr) && a === b, label, `rc=${p.status} 正本变=${a !== b} ${(p.stdout + p.stderr).replace(/\n/g, ' ').slice(0, 120)}`);
    };
    // ⑤a symlink root：--root 经 symlink 进，--out 用真实路径 → 仍判同根（inode 相同）
    const link5 = path.join(tmp, 'golden-ro-link'); fs.symlinkSync(g5, link5);
    refuseProbe('export5a', 'export ⑤a · --root 经 symlink → --out 落真实根仍 rc=1 报「拒写」且 objects.md 不变', link5, path.join(g5, 'objects.md'));
    // ⑤b 大小写别名：APFS 大小写不敏感，realpath 字符串永不相等但 inode 相同——出路径只改大小写。
    // 在 tmp 下另建含大写字母的目录名做 root，别名确定性可达；大小写敏感 FS（Linux）上 inode 本就不同、不该拦，
    // 此时改判「别名即另路径 → rc=0 且正本不变」，同一断言位两种 FS 都有定论。
    const g5c = path.join(tmp, 'GoldenCase'); fs.cpSync(GOLDEN, g5c, { recursive: true });
    const b5c = fs.readFileSync(path.join(g5c, 'objects.md'), 'utf8');
    const caseOut = path.join(tmp, 'goldencase', 'objects.md');
    const caseInsensitive = fs.existsSync(path.join(tmp, 'GOLDENCASE'));
    const r5c = run(['export', '--root', g5c, '--now', '2026-01-01T00:00:00Z', '--out', caseOut]);
    const a5c = fs.readFileSync(path.join(g5c, 'objects.md'), 'utf8');
    const b5ok = caseInsensitive
      ? r5c.status === 1 && /拒写/.test(r5c.stdout + r5c.stderr) && a5c === b5c
      : r5c.status === 0 && a5c === b5c;
    ok('export5b', b5ok, `export ⑤b · 大小写别名 --out（${caseInsensitive ? 'FS 不敏感 → rc=1 报「拒写」' : 'FS 敏感 → 另路径 rc=0'}）且 objects.md 不变`, `rc=${r5c.status} 正本变=${a5c !== b5c} ${(r5c.stdout + r5c.stderr).replace(/\n/g, ' ').slice(0, 120)}`);
    // ⑤c root 内子目录：out 的 dirname 不是 root 本身而是 root 的下级（sub 不存在 → 中间层 stat 失败仍须上溯命中）
    refuseProbe('export5c', 'export ⑤c · --out 落 root 内子目录（sub 不存在）→ rc=1 报「拒写」且 objects.md 不变', g5, path.join(g5, 'sub', 'x.json'));
  }

  // export ⑥：--root 整体不是本体目录 → rc=1（与 check / verify 缺件判红同口径，不走用法错 2）；两条入口各一
  {
    const nope = path.join(tmp, 'nope');
    const direct = spawnSync(process.execPath, [path.join(REPO, 'tools', 'export.mjs'), '--root', nope, '--now', '2026-01-01T00:00:00Z'], { encoding: 'utf8', cwd: REPO });
    ok('export6-direct', direct.status === 1 && /不是本体目录/.test(direct.stderr), 'export ⑥ · 根不存在 → rc=1（export.mjs 直跑）', `rc=${direct.status} ${direct.stderr.slice(0, 100)}`);
    r = run(['export', '--root', nope, '--now', '2026-01-01T00:00:00Z']);
    ok('export6-cli', r.status === 1 && /缺件/.test(r.stderr + r.stdout) && !/SyntaxError|ENOENT/.test(r.stderr), 'export ⑥ · 根不存在 → rc=1（fdeing.mjs export）', `rc=${r.status} ${(r.stdout + r.stderr).replace(/\n/g, ' ').slice(0, 100)}`);
  }

  // --version 单一源
  r = run(['--version']);
  ok('version', r.stdout.trim() === '1.0.0', '--version 出 1.0.0', r.stdout.trim());

  // 条数闸：键集合须与外部清单完全相等（缺一个 / 多一个都红）——防「削断言」「削清单」「插入假断言」「清单+断言同文件一起删」。
  const missing = EXPECTED.filter((k) => !ran.includes(k));
  const extra = ran.filter((k) => !EXPECTED.includes(k));
  if (missing.length || extra.length || ran.length !== EXPECTED.length) {
    const msg = `断言键集合不符：期望 ${EXPECTED.length} 条实得 ${ran.length} 条` +
      (missing.length ? `（缺 ${missing.join('、')}）` : '') + (extra.length ? `（多 ${extra.join('、')}）` : '');
    fails.push(msg); console.log(`  ✗ ${msg}`);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`selftest fdeing · ${pass} 过 / ${fails.length} 败`);
  return fails.length ? 1 : 0;
}
export function selftest() { return runSelftest(); }

#!/usr/bin/env node
// fdeing 入口：init · check · next · watch · verify · export（一个入口、六种模式）
// 用法：node tools/fdeing.mjs <mode> [flags] | --selftest | --version
// 退出码：0 成功（含 same/cover/黄灰）· 1 判红或写盘失败（gates_fail / regress / 运行期红 / 复算不一致 / 本体不可导出 / 写盘或导出失败）· 2 用法错误（T2 失灵可见）
// 判据正本：`AGENTS.md` §6 · `tools/lib/report.mjs` · `tools/lib/watch.mjs` · `handbook/12-export.md`

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './lib/version.mjs';
import { FOUR, readLines, sectionTitle, isSep, sha256File } from './lib/md-tables.mjs';
import { resolveStateDir, readJson, readJsonArray, assertStateDirOutsideRoot, assertOutOutsideRoot, WRITE_FAIL_CODES } from './lib/state-dir.mjs';
import { BANNER, formatHeadline, baselineShapeError, baselineFieldError } from './lib/report.mjs';
import { checkOnce, writeReport } from './check-ontology.mjs';
import { checkOnce as checkEvents, printRules } from './check-events.mjs';
import { runWatch, startWatch } from './lib/watch.mjs';
import { parseRateLimit, isIso8601 } from './lib/rules.mjs';
import { exportOntology } from './export.mjs';
import { selftest } from './lib/selftest-cli.mjs';

const guardStateDir = (fn) => { try { return fn(); } catch (e) { if (e.code === 'STATE_DIR_IN_REPO') usage(e.message); throw e; } }; // 显式 state-dir 进仓 → rc=2
// 持久 JSON 件损坏 / 非常规文件（软链·目录）/ 写盘失败 → 人话报错 + rc=1，不出裸栈（fail-closed，不覆写历史）
const STATE_JSON_ERRORS = new Set(['STATE_JSON_MALFORMED', 'STATE_JSON_NOT_REGULAR', 'STATE_JSON_WRITE']);
const stateJsonFail = (e) => STATE_JSON_ERRORS.has(e.code);

const MODES = ['init', 'check', 'next', 'watch', 'verify', 'export'];
const FLAGS = {
  init: ['profile', 'out'],
  check: ['root', 'baseline', 'out', 'state-dir'],
  next: ['root', 'state-dir'],
  watch: ['root', 'logs', 'state-dir', 'interval', 'once', 'now', 'rate-limit'],
  verify: ['report', 'root'],
  export: ['root', 'state-dir', 'out', 'now'],
};

function usage(msg) {
  if (msg) console.error(`✗ ${msg}`);
  console.error(`fdeing ${VERSION} · 结构通过 ≠ 语义通过
用法：node tools/fdeing.mjs <init|check|next|watch|verify|export> --flags | --selftest | --version
  init   --profile <场景画像.md> [--out <dir>]        四件骨架（表头固定 · 八张目标表示例行删 · 说明表原样保留 · 必填栏留 —）
  check  --root <dir> [--baseline <report.json>] [--out <file>] [--state-dir <dir>]
  next   --root <dir> [--state-dir <dir>]              定义缺口 + 运行期告警，≤15 行
  watch  --root <dir> [--logs <dir>] [--state-dir <dir>] [--interval <dur>] [--once] [--now YYYY-MM-DD] [--rate-limit N]
  verify --report <report.json> --root <dir>        同一报告 + 同一本体快照复算，逐字段相同才 rc=0（--root 必填）
  export --root <dir> [--out <file>] [--now <iso>] [--state-dir <dir>]   五件 md → 机读 JSON（契约 handbook/12-export.md）；表头红 / 缺件 rc=1 不出半份
  缺省 --state-dir：仓内 root 落 <仓根>/.fdeing（gitignored）；root 在任何 git 仓之外时缺省会落进被量根内 → 拒写 rc=1，须显式给 --state-dir 放 --root 外
  --selftest / --version 不带任何尾随参数；缺必填 flag · 多余参数 → 本用法 + 退出 2`);
  throw Object.assign(new Error(msg || 'usage'), { code: 'USAGE' });
}

/** 解析 argv：mode 在前，flags 在后；未知 flag / 缺值 / 多余位置参数 → 2。
 *  `--version` / `--selftest` 不带任何尾随参数（含 flag）：旧实现把其后的参数全部丢弃后 rc=0，
 *  `--selftest --bogus` 静默跑完 42 过、`--version --xyz` 静默打版本——用法错误被判成绿。
 *  另有三份 parseArgs（`export.mjs` · `check-ontology.mjs` · `check-events.mjs`），错误处理各异（usage / UsageError / usage(rc)），合并待办。 */
export function parseArgs(argv) {
  if (!argv.length) usage('缺 mode');
  const [mode, ...rest] = argv;
  if (mode === '--version' || mode === '--selftest') {
    if (rest.length) usage(`--${mode.slice(2)} 不接受尾随参数「${rest[0]}」`);
    return { [mode.slice(2)]: true };
  }
  if (!MODES.includes(mode)) usage(`未知 mode「${mode}」`);
  const a = { mode };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (!k.startsWith('--')) usage(`多余参数「${k}」`);
    const name = k.slice(2);
    if (!FLAGS[mode].includes(name)) usage(`${mode} 不接受 --${name}`);
    if (name === 'once') { a.once = true; continue; }
    const v = rest[++i];
    if (v === undefined || v.startsWith('--')) usage(`--${name} 缺值`);
    a[name] = v;
  }
  return a;
}

// ── init ──
const HERE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_FILE = path.join(HERE_DIR, '..', 'handbook', 'schema', 'tables.json');

/**
 * 从模板生成四件骨架：正文与节标题原样保留；tables.json 的 9 张表中落在四件内的 7 张 + graph 元素行表 → 表头 + 分隔 + 一行「—」；
 * 其它表（散文节说明表：objects §2 四问 / §3 四判据 · actions §3 全局约束 · verify §1 用法 / §3 观测表）原样保留整张含数据行。
 * 「示例行删」只对八张目标表（tables.json 落在四件内的 7 张 + graph 元素行表）成立：旧文案笼统写「示例行删」，骨架却仍带 21 行非目标表数据——说明表是方法论正文
 * （四问 / 四判据 / 约束 / 用法 / 观测示例），清成「—」会把这些判据抹掉；观测表的「示例 1..4」是给人照着写的样例，不是待填行。
 */
export function initSkeleton({ profile, out }) {
  const TPL = path.join(HERE_DIR, '..', 'templates');
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  const targets = new Map(schema.tables.map((t) => [`${t.file}#${t.section}`, t.columns]));
  targets.set('graph.md#元素行表 · 门 6 的唯一语法载体', ['类', '内容', '指回']);
  fs.mkdirSync(out, { recursive: true });
  const made = [];
  for (const k of FOUR) {
    const src = path.join(TPL, `${k}.md`);
    if (!fs.existsSync(src)) continue;
    const lines = readLines(src);
    const outLines = [];
    let section = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const t = sectionTitle(l);
      if (t) section = t;
      if (l.startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
        const key = `${k}.md#${section}`;
        const want = targets.get(key);
        const cols = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        if (want && JSON.stringify(cols) === JSON.stringify(want)) {
          outLines.push(l, lines[i + 1], `| ${want.map(() => '—').join(' | ')} |`);
          let j = i + 2;
          for (; j < lines.length && lines[j].startsWith('|'); j++) { /* 示例行丢弃 */ }
          i = j - 1;
        } else {
          // 非目标表：原样保留整张（含数据行）
          outLines.push(l, lines[i + 1]);
          let j = i + 2;
          for (; j < lines.length && lines[j].startsWith('|'); j++) outLines.push(lines[j]);
          i = j - 1;
        }
        continue;
      }
      outLines.push(l);
    }
    fs.writeFileSync(path.join(out, `${k}.md`), outLines.join('\n'));
    made.push(`${k}.md`);
  }
  // graph：只保留元素行表所在节及之前内容（画图指南是参考，骨架只要表）
  const g = path.join(out, 'graph.md');
  const gl = readLines(g);
  const tblIdx = gl.findIndex((l) => l.startsWith('| 类 | 内容 | 指回 |'));
  if (tblIdx > 0) {
    let secIdx = tblIdx; while (secIdx > 0 && !/^#{2,3}\s/.test(gl[secIdx])) secIdx--;
    fs.writeFileSync(g, ['# 业务图（骨架）', '', '元素行表语法见 templates/graph.md。每行一类一指回，表里没有的门 6 红。', '', ...gl.slice(secIdx, tblIdx + 3), ''].join('\n'));
  }
  // 注：verify 占位行保持全「—」（空表只判结构）；填了问题后「答得出吗」列写「未测」，不在 {是,否,未测} 的「—」会红。
  // 标记里的 profile 写相对 out 的路径（F2）：旧写法 path.resolve 落绝对路径，骨架目录一挪（换机 / 换挂载点）路径即失效。
  // G5（`tools/lib/gates.mjs`）对相对路径按 root 解析、绝对路径照用，两格式都认。
  // 两参都走 realpath（F2 返工）：`out` 是 `path.resolve` 原串、相对 profile 经 `process.cwd()` 吸收 realpath，起点不同源——
  // macOS `/tmp` 串的 out 与 `/private/tmp` 形态的 profile 前缀错位，写出 `../../../private/tmp/...`，骨架以 `/private` 串为 root 时 G5 红。两参同 realpath 后前缀一致。
  fs.writeFileSync(path.join(out, '.fdeing-init.json'), JSON.stringify({ profile: path.relative(fs.realpathSync(out), fs.realpathSync(profile)), at: new Date().toISOString() }, null, 2) + '\n');
  return made;
}

// ── next ──
/** 缺口单：定义缺口（红门）+ 运行期告警，合计 ≤15 行。返回 { lines, rc }。
 *  rc 与 `AGENTS.md` §6 出口契约一致：verdict=gates_fail / regress 或运行期硬门（R1–R4）红 → 1。 */
export function buildNext(root, stateDir, { now, rateLimit } = {}) {
  const { report } = checkOnce({ root, stateDir });
  const lines = [];
  // 运行期：按 --root 现算 checkEvents（`tools/lib/rules.mjs`），**不读** `--state-dir` 下的 alerts.json——
  // 落盘告警既不记 root 也不记新鲜度，跨 root 复用同一 state-dir 会把别的根的「无告警」当成本根的结论（运行期红被抹掉）。
  const fmtAlert = (level, gate, file, line, msg) => `运行期 · ${gate} [${level}] · ${file}:${line} · ${msg}`;
  const fold = (arr) => {
    const act = arr.filter((s) => !s.startsWith('运行期 · ') || !/\[grey\]/.test(s));
    const grey = arr.filter((s) => /\[grey\]/.test(s)).length;
    return grey ? [...act, `运行期 · grey ${grey} 条（not-measured，不计）`] : act;
  };
  const rules = checkEvents({ root, now, rateLimit }).rules;
  let run = fold(rules.filter((r) => r.status !== 'green').flatMap((r) => r.fail.map((f) => fmtAlert(r.status, r.gate, f.file, f.line, f.msg))));
  if (!run.length) run = ['运行期 · 无告警'];
  const cov = report.coverage ? `覆盖 · Q=${report.coverage.q.length} · verdict=${report.verdict}` : `覆盖 · null（gates 红）· verdict=${report.verdict}`;
  const def = report.gates.filter((g) => g.status === 'red').flatMap((g) => g.fail.map((f) => `定义期 · ${g.gate} ${g.name} · ${f.file}:${f.line} · ${f.msg}`));
  // 两段各自限行：定义期 ≤6、运行期 ≤6，保证两段都可见；超出各折叠一行。2 + 6 + 6 = 14（本函数两段各限 6 行）
  const cap = (arr, n, label) => arr.length <= n ? arr : [...arr.slice(0, n - 1), `…${label}另 ${arr.length - n + 1} 条见 report`];
  lines.push(`next · ${root}`, cov, ...cap(def, 6, '定义期'), ...cap(run, 6, '运行期'));
  const hardRed = rules.some((r) => ['R1', 'R2', 'R3', 'R4'].includes(r.gate) && r.status === 'red');
  const rc = report.verdict === 'gates_fail' || report.verdict === 'regress' || hardRed ? 1 : 0;
  return { lines, rc };
}

// ── verify ──
/** `VERIFY_FIELDS` 为逐字段比对清单；`target.{四件}.{path,sha256}` 与 `baseline.{path,sha256}` 不在数组内，另在下方单独比。
 *  不比 at / nonce（每次生成必变，属报告身份不属结论）。target.X = null 与非 null 视为差异，不跳过。 */
const VERIFY_FIELDS = ['banner', 'version', 'gates', 'coverage', 'verdict', 'regressed'];
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 同一 report + 同一本体快照复算：必比字段逐一同 → 0；任一差异 → 1。--root 必填（复算基准）。不承诺防篡改。 */
export function verifyReport({ report: reportFile, root }) {
  let rep;
  try { rep = readJson(reportFile); }
  catch (e) { if (e.code === 'STATE_JSON_MALFORMED' || e.code === 'STATE_JSON_NOT_REGULAR') return { ok: false, diff: ['report.unreadable'] }; throw e; }
  if (!rep) return { ok: false, diff: ['report.unreadable'] };
  if (!root) return { ok: false, diff: ['--root 必填'], usage: true };
  const r = path.resolve(root);
  const diff = [];

  // 基线：非空时先核 baseline 字段形状（对象 + path/sha256 可打印串），再核可读 / JSON 合法 / sha256 相符；
  // 任一不符 → diff 记名，baselineFile 置 null 按无基线复算（不传坏路径给 checkOnce）。字段形状非法不进 path.resolve，免 TypeError 裸栈。
  let baselineFile = null;
  if (rep.baseline) {
    const fieldBad = baselineFieldError(rep.baseline);
    if (fieldBad) {
      diff.push(`baseline.bad_shape（${fieldBad}）`);
    } else {
      const p = path.resolve(rep.baseline.path);
      const baseSha = sha256File(p);
      let baseRep = null;
      if (baseSha) { try { baseRep = readJson(p); } catch (e) { if (e.code !== 'STATE_JSON_MALFORMED' && e.code !== 'STATE_JSON_NOT_REGULAR') throw e; } }
      if (!baseSha || !baseRep) diff.push('baseline.unreadable');
      else if (baseSha !== rep.baseline.sha256) diff.push('baseline.sha256');
      else if (baselineShapeError(baseRep)) diff.push('baseline.bad_shape'); // 形状非法与 check 路线同口径：不交给 checkOnce 按无基线复算
      else baselineFile = p;
    }
  }
  let again;
  try { ({ report: again } = checkOnce({ root: r, baseline: baselineFile })); } // 不传 stateDir：默认 `<repo>/.fdeing`；verify 不写报告，故报告位置不影响复算
  catch (e) { if (e.code === 'BASELINE_GATES_FAIL') return { ok: false, diff: ['baseline.gates_fail'] }; throw e; } // 基线自身 gates_fail → 不可作回归基准，不出「复算一致」的假绿
  for (const k of VERIFY_FIELDS) if (!sameJson(rep[k], again[k])) diff.push(k);
  // target：四件逐件比；null vs 非 null = 差异
  for (const k of FOUR) {
    const a = rep.target?.[k] ?? null, b = again.target?.[k] ?? null;
    if (a === null || b === null) { if (a !== b) diff.push(`target.${k}${a === null ? '.missing-in-report' : '.missing-in-recompute'}`); continue; }
    if (a.path !== b.path) diff.push(`target.${k}.path`);
    if (a.sha256 !== b.sha256) diff.push(`target.${k}.sha256`);
  }
  // baseline 字段本身
  if (!sameJson(rep.baseline ?? null, again.baseline ?? null)) diff.push('baseline');
  return { ok: diff.length === 0, diff };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.version) { console.log(VERSION); return 0; }
  if (a.selftest) return selftest();

  if (a.mode === 'init') {
    if (!a.profile) usage('init 缺 --profile');
    if (a.out !== undefined && a.out.trim() === '') usage('--out 不能为空串；不给 --out 才回落当前目录');
    // fail-closed：--profile 是文档宣称的输入（见 usage() 的用法块），且 G5 会校验 `.fdeing-init.json` 的 profile 必须真实存在且可读
    // （`tools/lib/gates.mjs`）。旧实现从不读它 → 不存在的路径也 rc=0 并原样写进标记，随后 G5 必红。生成前先核，缺件即 rc=2 不出半份。
    const pf = path.resolve(a.profile);
    let st = null; try { st = fs.statSync(pf); } catch { usage(`--profile「${a.profile}」不存在`); }
    if (!st.isFile()) usage(`--profile「${a.profile}」不是文件`);
    try { fs.accessSync(pf, fs.constants.R_OK); } catch { usage(`--profile「${a.profile}」不可读`); }
    const out = path.resolve(a.out ?? '.');
    // 落点守卫（lstat 不穿透链接）：符号链接 / 已有文件 / 非空目录 / FIFO·设备·管道等非常规目标一律 rc=2 人话报错，
    // 不在 mkdir/writeFileSync 裸抛 EEXIST/ENOENT；空目录放行。
    let outLstat = null; try { outLstat = fs.lstatSync(out); } catch { outLstat = null; }
    if (outLstat) {
      if (outLstat.isSymbolicLink()) usage(`--out「${a.out ?? '.'}」是符号链接，init 不跟随链接覆写`);
      if (outLstat.isFile()) usage(`--out「${a.out ?? '.'}」已是文件，init 不覆写既有文件`);
      if (outLstat.isDirectory()) {
        if (fs.readdirSync(out).length) usage(`--out「${a.out ?? '.'}」已存在且非空，init 不覆写既有内容`);
        try { fs.accessSync(out, fs.constants.W_OK); }
        catch (e) { usage(`--out「${a.out ?? '.'}」不可写（${e.code ?? 'EACCES'}）：${e.message}。目录只读或权限不足，init 不写入`); }
      }
      else usage(`--out「${a.out ?? '.'}」非常规目标（FIFO/设备/管道等），init 不写入`);
    }
    let made;
    try { made = initSkeleton({ profile: a.profile, out }); }
    catch (e) {
      if (e && WRITE_FAIL_CODES.has(e.code)) {
        // 运行期写盘失败归 rc=1（非用法错 2）：尽力清理本次写出的半份骨架（预检已保证 --out 原本不存在或为空目录，
        // 只删本次目标四件与标记，不碰调用方既有文件），保证原地重跑可恢复。
        for (const name of [...FOUR.map((k) => `${k}.md`), '.fdeing-init.json']) {
          try { fs.unlinkSync(path.join(out, name)); } catch { /* 未写出或已不存在，清理尽力 */ }
        }
        console.error(`✗ --out「${a.out ?? '.'}」写入失败（${e.code}）：${e.message}。已清理本次半份骨架，请确认目录可写、路径祖先均为目录且磁盘未占满后原地重试`);
        return 1;
      }
      throw e;
    }
    console.log(`${BANNER}\n  init → ${out}（${made.length} 件：${made.join(' · ')}）\n  八张目标表（tables.json 落在四件内的 7 张 + graph 元素行表）已清成「—」待填；说明表（四问 · 四判据 · 全局约束 · 用法 · 观测示例）原样保留，不是待填行`); return 0;
  }
  if (a.mode === 'check') {
    if (!a.root) usage('check 缺 --root');
    if (a.out !== undefined && a.out.trim() === '') usage('--out 不能为空串；不给 --out 才落 state-dir/reports');
    let report, stateDir;
    try { ({ report, stateDir } = guardStateDir(() => checkOnce({ root: a.root, baseline: a.baseline, stateDir: a['state-dir'] }))); }
    catch (e) {
      if (e.code === 'BASELINE_GATES_FAIL' || e.code === 'BASELINE_UNUSABLE') { console.error(`✗ ${e.message}`); return 2; } // 基线不可用（gates_fail / 读入坏输入）→ rc=2（输入错，不出 same 假绿）
      if (e.code === 'REF_OUTSIDE_ROOT') { console.error(`✗ ${e.message}`); return 1; }
      throw e;
    }
    let file;
    try { file = writeReport(report, a.out, stateDir, path.resolve(a.root)); }
    catch (e) {
      if (e.code === 'OUT_IN_ROOT' || e.code === 'STATE_DIR_IN_ROOT') { console.error(`✗ ${e.message}`); return 1; } // --out / --state-dir 落本体根内 → 拒写，rc=1 不出绿
      if (e.code === 'ARTIFACT_WRITE') {
        // 结论优先：写盘失败不短接本体红——先透出红条摘要，再附写盘提示；写盘失败属运行失败归 1（非用法错 2）。
        console.log(formatHeadline(report));
        for (const g of report.gates) for (const f of g.fail) console.log(`  ✗ ${g.gate} ${g.name} · ${f.file}:${f.line} · ${f.msg}`);
        console.error(`✗ ${e.message}。本体判定已出（见上方摘要），报告未落盘`);
        return 1;
      }
      throw e;
    }
    console.log(formatHeadline(report));
    for (const g of report.gates) { if (g.status === 'green') console.log(`  ✓ ${g.gate} ${g.name}`); for (const f of g.fail) console.log(`  ✗ ${g.gate} ${g.name} · ${f.file}:${f.line} · ${f.msg}`); }
    if (report.verdict === 'regress') console.log(`  ↩ regressed: ${report.regressed.join(', ')}`);
    console.log(`  coverage: ${report.coverage ? `Q=${report.coverage.q.length}` : 'null（gates 红）'} · report: ${path.relative(process.cwd(), file)}`);
    return report.verdict === 'gates_fail' || report.verdict === 'regress' ? 1 : 0;
  }
  if (a.mode === 'next') {
    if (!a.root) usage('next 缺 --root');
    const root = path.resolve(a.root);
    const stateDir = guardStateDir(() => resolveStateDir(root, a['state-dir']));
    // 与 check/watch 同口径：运行态目录落本体根内 → 拒写 rc=1（next 虽不落 state，但口径一致，不留半条绕过通道）。
    try { assertStateDirOutsideRoot(stateDir, root); } catch (e) { if (e.code === 'STATE_DIR_IN_ROOT') { console.error(`✗ ${e.message}`); return 1; } throw e; }
    let built;
    try { built = buildNext(root, stateDir, {}); }
    catch (e) { if (e.code === 'REF_OUTSIDE_ROOT') { console.error(`✗ ${e.message}`); return 1; } throw e; }
    const { lines, rc } = built;
    for (const l of lines) console.log(l);
    return rc; // 出口契约：gates_fail / regress / 运行期硬门红 → 1
  }
  if (a.mode === 'watch') {
    if (!a.root) usage('watch 缺 --root');
    let rootIsDir = false;
    try { rootIsDir = fs.statSync(a.root).isDirectory(); } catch { rootIsDir = false; }
    if (!rootIsDir) { console.error(`✗ --root「${path.resolve(a.root)}」不存在或不是目录，无法量日志`); return 2; }
    const stateDir = guardStateDir(() => resolveStateDir(path.resolve(a.root), a['state-dir']));
    let rateLimit;
    try { rateLimit = parseRateLimit(a['rate-limit']); } catch (e) { if (e.code === 'USAGE') usage(e.message); throw e; }
    if (a.now && !isIso8601(a.now)) usage(`--now「${a.now}」不是 ISO 8601（YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss[Z|±HH:mm]）`);
    // interval 解析前移：once 与常驻同口径校验，非法值不致在 --once 路径 rc=0 放行。
    // 数值口径与 --rate-limit 一致：只收 `0` 或 `1-9` 起首的十进制数，拒前导零（`02s`/`00s` 拒，`0.5s` 留）。
    const iv = a.interval ?? '2s';
    const ivMatch = /^(0|[1-9]\d*)(\.\d+)?(ms|s)?$/.exec(iv);
    const ms = ivMatch ? parseFloat(ivMatch[1] + (ivMatch[2] ?? '')) * (ivMatch[3] === 'ms' ? 1 : 1000) : NaN;
    if (!Number.isFinite(ms) || ms <= 0) usage(`--interval「${iv}」无法解析为毫秒`);
    const opts = { root: path.resolve(a.root), logs: a.logs, stateDir, now: a.now, rateLimit, once: !!a.once };
    // 运行态落 --root 内 → 拒写 rc=1（runWatch 内同守卫；此处先拦一次，常驻模式不致起进程后才失败）
    try { assertStateDirOutsideRoot(stateDir, opts.root); for (const n of ['events.jsonl', 'window.json', 'alerts.json']) assertOutOutsideRoot(path.join(stateDir, n), opts.root); } catch (e) { if (e.code === 'STATE_DIR_IN_ROOT' || e.code === 'OUT_IN_ROOT') { console.error(`✗ ${e.message}`); return 1; } throw e; }
    // runWatch 内对三个落盘件各过一次 assertOutOutsideRoot（state-dir 内单文件链接 → root 正本）：OUT_IN_ROOT 同口径 rc=1 不出栈
    if (a.once) { let out; try { out = runWatch(opts); } catch (e) { if (e.code === 'OUT_IN_ROOT' || stateJsonFail(e)) { console.error(`✗ ${e.message}`); return 1; } throw e; } const { rules, state } = out; const rc = printRules(rules); console.log(`  state: mode=${state.mode} · events=${state.eventsTotal} · watermarks=${JSON.stringify(state.watermarks)}`); return rc; }
    // 常驻：按 interval 轮询，每 tick 增量 + 推水位；SIGINT/SIGTERM 清 interval 不留孤儿
    console.log(`${BANNER}\n  watch · ${opts.root} · 每 ${iv} · state-dir ${stateDir} · Ctrl-C 退出`);
    let last = null;
    let watch;
    try {
      watch = startWatch({ ...opts, intervalMs: ms, onError: (e) => { if (stateJsonFail(e)) { console.error(`✗ ${e.message}`); process.exit(1); } throw e; } }, (rules, delta, r) => {
        last = r;
        console.log(`  ${new Date().toISOString()} tick · 新增事件 ${delta.length} · 累计 ${r.state.eventsTotal} · 水位 ${JSON.stringify(r.state.watermarks)}`);
        for (const rr of rules) if (rr.status !== 'green') for (const f of rr.fail) console.log(`    ${rr.status} ${rr.gate} · ${f.file}:${f.line} · ${f.msg}`);
      });
    } catch (e) { if (stateJsonFail(e)) { console.error(`✗ ${e.message}`); return 1; } throw e; }
    // 终止退出码反映「红条」：最后一次 tick 的硬门红 ∪ 本次 watch 累计未消除的红条（`<state-dir>/alerts.json`，累计语义不变）。
    // 第 2 tick 起 delta=0 → 规则转绿、控制台红条消失，但红条仍留在 alerts.json 里未消除；只看最后一次 tick 会把红判成绿（rc=0）。
    // 有红 rc=1 · 无红 rc=0（出口契约见 `AGENTS.md` §6），不是无条件 rc=1。终止时把红条摘要打出来，人眼不必翻 alerts.json。
    // 累计红核对严格读 alerts.json：不存在（首启）→ 空集合；存在但为 JSON null / 损坏 / 不可解析 / 非数组
    // → fail-closed（人话报错 + rc=1，不出裸栈，也不把累计红抹成「无未消除红条」）。
    const alertsFile = path.join(stateDir, 'alerts.json');
    const shutdown = () => {
      watch.stop();
      console.log('  watch 已停止');
      let alerts = [];
      try { alerts = readJsonArray(alertsFile); }
      catch (e) {
        if (stateJsonFail(e)) { console.error(`✗ ${e.message}`); process.exit(1); }
        throw e;
      }
      const alertsReds = alerts.filter((a) => a.level === 'red');
      const seen = new Set(alertsReds.map((a) => `${a.gate}|${a.file}|${(a.evidence ?? []).join(',')}`));
      const tickReds = (last?.rules ?? []).filter((r) => r.status === 'red').flatMap((r) => r.fail.map((f) => ({ gate: r.gate, file: f.file, line: f.line, msg: f.msg })));
      const extra = tickReds.filter((f) => !seen.has(`${f.gate}|${f.file}|${f.line}`));
      const all = [...alertsReds.map((a) => ({ gate: a.gate, file: a.file, line: (a.evidence ?? [])[0], msg: a.msg })), ...extra];
      for (const a of all) console.log(`    red ${a.gate} · ${a.file}:${a.line} · ${a.msg}`);
      console.log(all.length ? `  ✗ 未消除红条 ${all.length} 条 → rc=1` : '  ✓ 无未消除红条 → rc=0');
      process.exit(all.length ? 1 : 0);
    };
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
    return new Promise(() => {}); // 常驻，由信号退出
  }
  if (a.mode === 'verify') {
    if (!a.report) usage('verify 缺 --report');
    if (!a.root) usage('verify 缺 --root（复算基准，不猜 report 所在目录）');
    let verified;
    try { verified = verifyReport({ report: a.report, root: a.root }); }
    catch (e) { if (e.code === 'REF_OUTSIDE_ROOT') { console.error(`✗ ${e.message}`); return 1; } throw e; }
    const { ok, diff } = verified;
    console.log(`${BANNER}\n  verify · ${ok ? '复算一致（同输入同结论）' : `复算不一致：${diff.join(' · ')}`}\n  档位：只做复算一致性，v1.0 无签名，不承诺防篡改`);
    return ok ? 0 : 1;
  }
  if (a.mode === 'export') {
    // --root 必填：六模式同一口径「缺必填 flag → 打印用法并退出 2」（F1）。无参 export 旧实现静默导出 ontology/ 并 rc=0，
    // 与其它五模式（init 缺 --profile / check 缺 --root … 皆 rc=2）不一致，README「任何命令都打用法」的承诺也不成立。
    // tools/export.mjs 直接调用仍保留 ontology/ 缺省（其头注自陈），本处只收 fdeing.mjs 入口。
    if (!a.root) usage('export 缺 --root（本体目录；不猜 ontology/）');
    if (a.out !== undefined && a.out.trim() === '') usage('--out 不能为空串；不给 --out 才写 stdout');
    // 五件 md → 机读 JSON；rc 透传（0 · 1 表头红/缺件 · 2 用法）
    const { rc } = exportOntology({ root: path.resolve(a.root), out: a.out, now: a.now, stateDir: a['state-dir'] });
    return rc;
  }
  usage('未知 mode');
}

// 入口守卫：双向 realpath 归一后比较。realpath 相等（含经符号链接调 CLI）才执行 main() 并以 main 返回值退出；
// 作为库被 import（含动态路径 import()）时 argv[1] 指向调用方入口，只导出函数、不跑 main()，也绝不 process.exit 杀宿主。
const __rp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const __self = __rp(fileURLToPath(import.meta.url));
const __argv1 = process.argv[1] ? __rp(process.argv[1]) : '';
if (__argv1 === __self) { try { process.exit(await main()); } catch (e) { if (e.code === 'USAGE') process.exit(2); throw e; } }

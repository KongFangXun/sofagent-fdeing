#!/usr/bin/env node
// 尺子 A：定义期七门 + 覆盖集合四值判定 + --check-schema + --selftest + --version
// 用法：node tools/check-ontology.mjs --root <本体根> [--baseline <report.json>] [--out <file>] [--state-dir <dir>]
//      node tools/check-ontology.mjs --check-schema [<tables.json>]   # 比对 schema 与 templates/ 表头
//      node tools/check-ontology.mjs --selftest                       # 七门各一红
// 退出码：0 绿（含 same/cover）· 1 有红门或 regress · 2 用法错误（T2 失灵可见）
// 判据正本：`tools/lib/gates.mjs` 七门 · `tools/lib/report.mjs`

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './lib/version.mjs';
import { FOUR, readLines, parseTables, stripInvisible } from './lib/md-tables.mjs';
import { runGates } from './lib/gates.mjs';
import { resolveStateDir, resolveRepoRoot, assertOutOutsideRoot, assertStateDirOutsideRoot, WRITE_FAIL_CODES, WriteArtifactError } from './lib/state-dir.mjs';
import { coverageSet, judgeVerdict, buildReport, formatHeadline, BANNER, baselineShapeError } from './lib/report.mjs';
import { selftest } from './lib/selftest-ontology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SCHEMA = path.join(REPO, 'handbook', 'schema', 'tables.json');

function usage(msgOrRc = 2) {
  if (typeof msgOrRc === 'string') { console.error(`✗ ${msgOrRc}`); throw Object.assign(new Error(msgOrRc), { code: 'USAGE' }); }
  console.error('用法：check-ontology --root <dir> [--baseline <report.json>] [--out <file>] [--state-dir <dir>] | --check-schema [tables.json] | --selftest | --version');
  throw Object.assign(new Error('usage'), { code: 'USAGE', rc: msgOrRc });
}

/** 解析 argv：未消费的位置参数 → rc=2；`--selftest` / `--version` 不带尾随参数；`--check-schema` 只豁免 `a._[0]`（schema 路径），多于一个即拒。
 *  旧实现把位置参数静默收进 `a._` 后无视——`--root toy extra-bogus-arg` / `--selftest extra-bogus-arg` / `--version extra-bogus-arg`
 *  三者均静默 rc=0 判绿。另有三份 parseArgs（`fdeing.mjs` · `export.mjs` · `check-events.mjs`），错误处理各异，合并待办。 */
export function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--root' || k === '--baseline' || k === '--out' || k === '--state-dir') { const v = argv[++i]; if (v === undefined || v.startsWith('--')) usage(`${k} 缺值`); a[k.slice(2)] = v; }
    else if (k === '--check-schema' || k === '--selftest' || k === '--version') {
      if (a[k.slice(2)]) usage(`--${k.slice(2)} 重复`);
      a[k.slice(2)] = true;
      if (k !== '--check-schema' && i + 1 < argv.length) usage(`--${k.slice(2)} 不接受尾随参数「${argv[i + 1]}」`);
    }
    else if (k.startsWith('--')) usage();
    else a._.push(k);
  }
  if (a._.length && !a['check-schema']) usage(`多余参数「${a._[0]}」`);
  if (a['check-schema'] && a._.length > 1) usage(`--check-schema 只接受一个 schema 路径，多余「${a._[1]}」`);
  return a;
}

/** --check-schema：tables.json 的 9 张表头逐字等于 templates/。独立于 --selftest（工具坏 ≠ 数据漂移）。 */
export function checkSchema(schemaFile = SCHEMA, templatesDir = path.join(REPO, 'templates')) {
  const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
  const errs = [];
  if (schema.tables.length !== 9) errs.push(`tables.json 应收 9 张，实收 ${schema.tables.length}`);
  const seen = new Set();
  for (const t of schema.tables) {
    const key = `${t.file}#${t.section}`;
    if (seen.has(key)) errs.push(`重复项 ${key}`);
    seen.add(key);
    const lines = readLines(path.join(templatesDir, t.file));
    if (!lines) { errs.push(`模板缺件 ${t.file}`); continue; }
    const hit = parseTables(lines).find((x) => x.section === t.section);
    if (!hit) { errs.push(`${key}：模板无此节`); continue; }
    if (JSON.stringify(hit.columns) !== JSON.stringify(t.columns)) errs.push(`${key}：表头漂移\n    tables.json ${JSON.stringify(t.columns)}\n    templates/  ${JSON.stringify(hit.columns)}`);
  }
  return errs;
}

/** 跑一次完整 check，返回 report。 */
export function checkOnce({ root, baseline, stateDir, schemaFile = SCHEMA }) {
  const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
  root = path.resolve(root);
  const { gates, L } = runGates(root, schema);
  const curQ = coverageSet(L.get('verify.questions'));
  let baseQ = null, baseReport = null;
  if (baseline) {
    baseReport = path.resolve(baseline);
    // fail-closed：坏输入（缺件 ENOENT / 目录 EISDIR / 权限 EACCES / 畸形 JSON SyntaxError）统一类型化收口，
    // 不出裸栈、不按内部错配出口码；code=BASELINE_UNUSABLE，调用方转 rc=2（输入错误）。
    let b;
    try {
      b = JSON.parse(fs.readFileSync(baseReport, 'utf8'));
    } catch (e) {
      const reason = e.code ?? 'BAD_JSON';
      const detail = e.code ? e.message : '内容不是合法 JSON';
      const bad = new Error(`基线「${baseReport}」读入失败（${reason}）：${detail}。请确认路径存在、是常规文件且内容为 JSON`);
      bad.code = 'BASELINE_UNUSABLE';
      throw bad;
    }
    // 形状 fail-closed：可解析但结构非法（数组/数字/裸对象缺字段）不得静默按「无基线」复算假绿；
    // code=BASELINE_UNUSABLE，调用方转 rc=2 人话，含路径与形状原因，不出裸栈。
    const shapeBad = baselineShapeError(b);
    if (shapeBad) {
      const bad = new Error(`基线「${baseReport}」形状非法：${shapeBad}。请确认这是一份 fdeing 报告（含 verdict/gates/coverage 等字段）`);
      bad.code = 'BASELINE_UNUSABLE';
      throw bad;
    }
    // fail-closed：基线不可作回归基准的三种情形（任一即拒，code=BASELINE_GATES_FAIL）：
    //  ① verdict 归一为 gates_fail；② coverage 为 null（buildReport 中红门签名即 coverage=null；
    //     coverage 缺失/undefined 已由形状门先拒，此处不再留不可达分支）；
    //  ③ 任一 gate 状态为 red（本体门状态枚举仅 green/red/yellow）。
    // 旧实现只看 verdict 字符串：手造基线带红门却写 verdict=same + 非空 coverage，会绕过守卫被当可用基准。
    // 判为「基线不可用」：调用方转 rc≠0 + 明确报错，不出 same。
    // 注：verdict/gate 字符串的空白/格式/不可见字符已由形状门拒绝，此处再做归一比对是纵深冗余，不承担形状校验职责。
    const redGate = (Array.isArray(b.gates) ? b.gates : []).some((g) => g && g.status === 'red');
    const covNull = b.coverage === null;
    if (stripInvisible(b.verdict).trim() === 'gates_fail' || covNull || redGate) {
      const e = new Error(`基线自身不可作回归基准（${baseReport}）：verdict=gates_fail、coverage 缺失或有红门之一命中；其 coverage 无 Q 可比，请换一份 gates 全绿的基线，或去掉 --baseline 单跑`);
      e.code = 'BASELINE_GATES_FAIL';
      throw e;
    }
    baseQ = b.coverage?.q ?? [];
  }
  const { v, regressed } = judgeVerdict(gates, baseQ, curQ);
  const repoRoot = resolveRepoRoot(root);
  const coverage = { q: curQ, answered: curQ.length, unanswered: L.get('verify.questions').rows.filter((r) => r.cells[3] === '否').length, untested: L.get('verify.questions').rows.filter((r) => r.cells[3] === '未测').length, version: 1 };
  const targets = Object.fromEntries(FOUR.map((k) => [k, fs.existsSync(path.join(root, `${k}.md`)) ? path.join(root, `${k}.md`) : null]));
  const report = buildReport({ repoRoot, targets, gates, coverage, verdict: v, regressed, baseReport });
  return { report, stateDir: resolveStateDir(root, stateDir) }; // 无条件解析：显式 stateDir 进仓即抛 StateDirInRepoError（调用方转 rc=2）
}

/** 落报告：--out 指定则写那里；否则 <state-dir>/reports/<at>.json。返回路径。
 *  两条落点都按 inode 守 root：--out 落 --root 内 → OutInRootError（否则会覆盖被量的正本而 rc 仍 0）；
 *  不传 --out 而 state-dir 落 --root 内 → StateDirInRootError（否则报告落进被量根，硬线被绕过一半）。
 *  判据同 `tools/export.mjs`。守卫在 mkdir/write 之前，拒写时 root 内零新增。 */
export function writeReport(report, out, stateDir, root) {
  const file = out ? assertOutOutsideRoot(out, root ?? report.root ?? '.') : path.join(stateDir, 'reports', `${report.at.replace(/[:.]/g, '-')}.json`);
  if (root) assertStateDirOutsideRoot(path.dirname(file), root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  } catch (e) {
    if (WRITE_FAIL_CODES.has(e.code)) throw new WriteArtifactError(file, e);
    throw e;
  }
  return file;
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.version) { console.log(VERSION); return 0; }
  if (a.selftest) return selftest();
  if (a['check-schema'] !== undefined) {
    const f = a._[0] ?? SCHEMA;
    const errs = checkSchema(f);
    if (errs.length) { console.log(BANNER); errs.forEach((e) => console.log(`  ✗ ${e}`)); console.log(`FAIL schema · ${errs.length} 项`); return 1; }
    console.log(`${BANNER}\n  ✓ tables.json 9 张表头逐字等于 templates/`); return 0;
  }
  if (!a.root) usage();
  let report, stateDir;
  try { ({ report, stateDir } = checkOnce({ root: a.root, baseline: a.baseline, stateDir: a['state-dir'] })); }
  catch (e) {
    if (e.code === 'STATE_DIR_IN_REPO') usage(e.message); // 进仓 → rc=2
    if (e.code === 'BASELINE_GATES_FAIL' || e.code === 'BASELINE_UNUSABLE') { console.error(`✗ ${e.message}`); return 2; } // 基线不可用（gates_fail / 读入坏输入）→ rc=2，不出 same 假绿
    if (e.code === 'REF_OUTSIDE_ROOT') { console.error(`✗ ${e.message}`); return 1; }
    throw e;
  }
  let file;
  try { file = writeReport(report, a.out, stateDir, path.resolve(a.root)); }
  catch (e) {
    if (e.code === 'OUT_IN_ROOT' || e.code === 'STATE_DIR_IN_ROOT') { console.error(`✗ ${e.message}`); return 1; } // 拒写被量根 → rc=1，不出绿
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
  for (const g of report.gates) {
    if (g.status === 'green') console.log(`  ✓ ${g.gate} ${g.name}`);
    for (const f of g.fail) console.log(`  ✗ ${g.gate} ${g.name} · ${f.file}:${f.line} · ${f.msg}`);
  }
  if (report.verdict === 'regress') console.log(`  ↩ regressed: ${report.regressed.join(', ')}`);
  console.log(`  coverage: ${report.coverage ? `Q=${report.coverage.q.length} · 否=${report.coverage.unanswered} · 未测=${report.coverage.untested}` : 'null（gates 红）'}`);
  console.log(`  report: ${path.relative(process.cwd(), file)}`);
  return report.verdict === 'gates_fail' || report.verdict === 'regress' ? 1 : 0;
}

// 入口守卫：双向 realpath 归一后比较。realpath 相等（含经符号链接调 CLI）才执行 main() 并以 main 返回值退出；
// 作为库被 import（含动态路径 import()）时 argv[1] 指向调用方入口，只导出函数、不跑 main()，也绝不 process.exit 杀宿主。
const __rp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const __self = __rp(fileURLToPath(import.meta.url));
const __argv1 = process.argv[1] ? __rp(process.argv[1]) : '';
if (__argv1 === __self) { try { process.exit(main()); } catch (e) { if (e.code === 'USAGE') process.exit(e.rc ?? 2); throw e; } }

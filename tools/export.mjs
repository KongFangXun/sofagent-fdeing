#!/usr/bin/env node
// 本体导出器：五件 md → 一份机读 JSON（契约正本 `handbook/12-export.md` §2）。
// Ontology exporter: five md files → one machine-readable JSON (contract: `handbook/12-export.md` §2).
//
// 用法 / Usage：
//   node tools/export.mjs [--root <dir>] [--state-dir <dir>] [--out <file>] [--now <iso>]
//     --root       本体目录，默认 `ontology/`（本仓自用实例） / ontology dir, default `ontology/`
//     --state-dir  运行态目录（本版接受但不落盘，只为与 watch 口径对齐）/ accepted, not written in v1
//     --out        写文件（默认写 stdout）/ write to file (default: stdout)
//     --now        ISO 8601，固定 meta.generated_at（默认当前时刻）/ pin meta.generated_at
//
// 退出码 / Exit codes：
//   0 成功 / success
//   1 本体缺件或表头红（`locateTables` 的 issue：missing-file · header-mismatch · missing-section · duplicate；含 --root 整体不是本体目录），
//     或 --out 落在本体根内（含 symlink · /tmp 别名 · 大小写 · 子目录，按 inode 比对；拒写防覆盖正本），或 --out 写盘/写入失败
//     / ontology missing file, red header, --out inside root (inode-compared incl. alias / subdir; refused), or --out write failure
//     不出半份，报哪一件哪一行 / nothing is emitted, names file and line
//   2 用法错误（未知 flag · 缺值 · --state-dir 进仓）/ usage error (unknown flag · missing value · state-dir inside repo)
//
// 确定性：同快照 + 同 --now → 逐字节相同；键序按契约表顺序，数组按源表行序。
// Determinism: same snapshot + same --now → byte-identical; key order follows the contract, arrays follow source row order.
// 只读本体，不写任何被量的文件。/ Read-only on the ontology; never writes a file it measures.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { locateTables, matchTarget, sha256File, diffColumns, dataRows } from './lib/md-tables.mjs';
import { isIso8601 } from './lib/rules.mjs';
import { resolveStateDir, resolveRepoRoot, assertOutOutsideRoot, WRITE_FAIL_CODES } from './lib/state-dir.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
export const SCHEMA_FILE = path.join(REPO, 'handbook', 'schema', 'tables.json');
const DEFAULT_ROOT = path.join(REPO, 'ontology');
const FLAGS = new Set(['root', 'state-dir', 'out', 'now']);

/** 导出契约版本：只有字段含义变才升；加字段不升。 */
export const CONTRACT_VERSION = '1';
/** source_digest 纳入的件：四件（`objects` `actions` `verify` 必备 + `bots` 可选，有件才入 digest）。`graph` 不入 digest，hash 契约不扩。 */
const DIGEST_FILES = ['actions.md', 'bots.md', 'objects.md', 'verify.md'];
/** 必备三件：缺件 rc=1。bots / graph 非必备（golden / init 骨架可无此件）→ bots[] handoffs[] 为空，不是报错。 */
const REQUIRED_FILES = ['objects.md', 'actions.md', 'verify.md'];
const OPTIONAL_FILES = ['bots.md', 'graph.md'];
/** 导出要读的表（表头红即 rc=1）。 */
const NEEDED = ['objects.candidates', 'objects.states', 'actions.actions', 'bots.bots', 'bots.handoffs'];

const cell = (e, r, name) => r.cells[e.columns.indexOf(name)] ?? '';
const split = (s) => (s ?? '').split('·').map((x) => x.trim()).filter(Boolean);

/** 解析 argv：未知 flag / 缺值 → 抛 UsageError（调用方转 rc=2）。
 *  另有三份 parseArgs（`fdeing.mjs` · `check-ontology.mjs` · `check-events.mjs`），错误处理各异，合并待办。 */
export class UsageError extends Error {}
export function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) throw new UsageError(`多余参数「${k}」`);
    const name = k.slice(2);
    if (!FLAGS.has(name)) throw new UsageError(`未知 flag「${name}」`);
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} 缺值`);
    a[name] = v;
  }
  return a;
}

/** 四件 sha256：按文件名排序，bytes 以 \0 拼接后取 hex；可选件（bots）有则纳入。缺件返回 null。 */
export function sourceDigest(root) {
  // 优先级按 && 高于 || 原样加括号：必备件恒入；可选件只在存在时入
  const names = DIGEST_FILES.filter((n) => REQUIRED_FILES.includes(n) || (OPTIONAL_FILES.includes(n) && sha256File(path.join(root, n)))).sort();
  const parts = [];
  for (const n of names) {
    const f = path.join(root, n);
    if (!sha256File(f)) return { digest: null, missing: n };
    parts.push(fs.readFileSync(f));
  }
  const h = createHash('sha256');
  for (let i = 0; i < parts.length; i++) { if (i) h.update('\0'); h.update(parts[i]); }
  return { digest: h.digest('hex'), missing: null };
}

/** 本体缺件 / 表头红 → 抛 OntologyError（调用方转 rc=1，报哪一件哪一行）。 */
export class OntologyError extends Error {}
function requireReadable(L) {
  const problems = [];
  for (const f of REQUIRED_FILES) {
    const e = [...L.values()].find((x) => x.file === f);
    if (e && e.issue === 'missing-file') problems.push(`${f}:0 · 缺件`);
  }
  for (const id of NEEDED) {
    const e = L.get(id);
    if (!e || (e.found && !e.issue) || e.issue === 'missing-file') continue; // 可读或 bots 缺件 = 空数组；duplicate / header-mismatch 落到下方判红
    if (e.issue === 'header-mismatch') problems.push(`${e.file}:${e.actualLine} · 表头红：${diffColumns(e.actual, e.expected)}`);
    else if (e.issue === 'missing-section') problems.push(`${e.file}:0 · 缺节「${e.section}」`);
    else if (e.issue === 'duplicate') problems.push(`${e.file}:${e.duplicateLines?.[0] ?? e.line} · 重复定义「${e.section}」`);
  }
  if (problems.length) throw new OntologyError(problems.join('\n  '));
}

/** 五件 → 契约对象。键序固定：domain · contract_version · meta · objects · bots · handoffs · criteria。 */
export function buildOntology({ root, now, repoRoot }) {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  const L = locateTables(root, schema);
  requireReadable(L);
  const C = L.get('objects.candidates'), S = L.get('objects.states'), A = L.get('actions.actions');
  const B = L.get('bots.bots'), H = L.get('bots.handoffs');

  // objects[]：候选表一行一对象；states 同对象；actions 按 matchTarget 归属
  const cands = dataRows(C).map((r) => cell(C, r, '候选名称'));
  const objects = cands.map((id) => ({
    id,
    name: id,
    states: dataRows(S).filter((r) => cell(S, r, '对象') === id).map((r) => cell(S, r, '状态')),
    actions: dataRows(A).filter((r) => matchTarget(cell(A, r, '作用对象'), cands) === id).map((r) => cell(A, r, '动作')),
  }));

  // bots[]：六列逐列映射；retired_at 本版恒 null（源表无退役列）
  const bots = dataRows(B).map((r) => ({
    bot_id: cell(B, r, 'bot_id'),
    name: cell(B, r, 'bot_id'),
    object: cell(B, r, '作用对象'),
    actions: split(cell(B, r, '动作集合')),
    approver: cell(B, r, '权限面（谁有权批）'),
    owner: cell(B, r, '责任人'),
    retired_at: null,
  }));

  // handoffs[]：只从「下游」列出边（from=bot_id · to=下游各项 · object=from 的 object · trigger=handoff）；
  // 「上游」列是下游列的逆矩阵，若也出边会把同一条边记两次。「无」跳过。
  const objOf = new Map(bots.map((b) => [b.bot_id, b.object]));
  const handoffs = [];
  for (const r of dataRows(H)) {
    const id = cell(H, r, 'bot_id');
    for (const down of split(cell(H, r, '下游'))) {
      if (down === '无') continue;
      handoffs.push({ from: id, to: down, object: objOf.get(id) ?? null, trigger: 'handoff' });
    }
  }

  const { digest, missing } = sourceDigest(root);
  if (!digest) throw new OntologyError(`${missing}:0 · 缺件`);

  return {
    domain: path.basename(repoRoot),
    contract_version: CONTRACT_VERSION,
    meta: { generated_at: now, source_digest: digest },
    objects,
    bots,
    handoffs,
    criteria: [],
  };
}

/** 入口函数（fdeing.mjs export 模式调用）：返回 { rc, text, error }。root 缺省 ontology/。 */
export function exportOntology({ root, out, now, stateDir, repoRoot, stdout = console.log, stderr = console.error }) {
  if (out !== undefined && String(out).trim() === '') { stderr('✗ --out 不能为空串；不给 --out 才写 stdout'); return { rc: 2 }; }
  root = path.resolve(root ?? DEFAULT_ROOT);
  let resolvedState;
  try {
    resolvedState = resolveStateDir(root, stateDir); // 进仓约束与 fdeing.mjs 同口径（StateDirInRepoError）
  } catch (e) {
    if (e.code === 'STATE_DIR_IN_REPO') { stderr(`✗ ${e.message}`); return { rc: 2 }; }
    throw e;
  }
  void resolvedState; // 本版不落 state
  const generatedAt = now ?? new Date().toISOString();
  if (!isIso8601(generatedAt)) { stderr(`✗ --now「${now}」不是 ISO 8601（YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss[Z|±HH:mm]）`); return { rc: 2 }; }
  const outPath = out ? path.resolve(out) : null;
  let obj;
  try {
    // 只读本体：--out 落在 root 内、或 --out 本身是符号链接、或祖先目录经链接进 root 子目录，一律拒写。
    // 此前这里内联一份只查祖先 inode 的旧守卫：无 lstat 分支（--out 是指向 root 内正本的文件链接 → 覆写而 rc=0），
    // 且字面上溯漏目录链接进 root 子目录——与 state-dir.mjs 的守卫已不同口径。改 import 同一函数，去内联副本。
    if (outPath) {
      try { fs.statSync(root); } catch { throw new OntologyError(`本体根不存在：${root}`); }
      try { assertOutOutsideRoot(outPath, root); } catch (e) { throw new OntologyError(e.message); }
    }
    obj = buildOntology({ root, now: generatedAt, repoRoot: repoRoot ?? resolveRepoRoot(root) });
  } catch (e) {
    if (e instanceof OntologyError) { stderr(`✗ 本体不可导出：\n  ${e.message}`); return { rc: 1 }; }
    throw e;
  }
  const text = JSON.stringify(obj, null, 2) + '\n';
  if (outPath) {
    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, text);
    } catch (e) {
      if (WRITE_FAIL_CODES.has(e.code)) { stderr(`✗ --out「${out}」写盘失败（${e.code}）：${e.message}。请确认目录可写、路径祖先均为目录且磁盘未占满`); return { rc: 1 }; }
      throw e;
    }
  }
  else stdout(text);
  return { rc: 0, text, out };
}

async function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); }
  catch (e) { if (e instanceof UsageError) { console.error(`✗ ${e.message}\n用法：node tools/export.mjs [--root <dir>] [--state-dir <dir>] [--out <file>] [--now <iso>]`); return 2; } throw e; }
  const root = path.resolve(a.root ?? DEFAULT_ROOT);
  // 根不是本体目录（四件全缺）→ rc=1，与 check / verify 缺件判红同口径；不用 2（2 只留用法错）
  if (!fs.existsSync(path.join(root, 'objects.md')) && !fs.existsSync(path.join(root, 'actions.md'))) {
    console.error(`✗ 本体不可导出：${root} 不是本体目录（objects.md / actions.md 均缺）`); return 1;
  }
  return exportOntology({ root, out: a.out, now: a.now, stateDir: a['state-dir'] }).rc;
}

// 入口守卫：双向 realpath 归一后比较。realpath 相等（含经符号链接调 CLI）才执行 main() 并以 main 返回值退出；
// 作为库被 import（含动态路径 import()）时 argv[1] 指向调用方入口，只导出函数、不跑 main()，也绝不 process.exit 杀宿主。
const __rp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const __self = __rp(fileURLToPath(import.meta.url));
const __argv1 = process.argv[1] ? __rp(process.argv[1]) : '';
if (__argv1 === __self) process.exit(await main());

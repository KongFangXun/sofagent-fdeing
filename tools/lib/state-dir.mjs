// state-dir 三级择一：--state-dir > 从 --root 上溯首个含 .git 的目录 > <root>/.fdeing
// 落点规则：`AGENTS.md` §6（runtime 契约「--state-dir 让运行态不进仓」）。watch --root toy 不得把运行态写进 toy/。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本件所在仓根（tools/lib/ 上两级）：无 .git 时的仓根候选——脚本住在仓里，仓根就是它的祖父目录。 */
const SCRIPT_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 从 start 上溯首个含 .git 的目录；找不到返回 null。 */
export function findRepoRoot(start) {
  let cur = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/** 运行态目录非法：在仓内却不是 <repo>/.fdeing（或其子路径）。调用方应转 rc=2（用法错误），不落任何文件。 */
export class StateDirInRepoError extends Error {
  constructor(dir, allowed) { super(`--state-dir「${dir}」在仓内且非 ${allowed}；运行态不入库——用 <repo>/.fdeing 或仓外路径（如 /tmp/x）`); this.code = 'STATE_DIR_IN_REPO'; }
}

/** 路径归一：解析符号链接（macOS /var → /private/var 这类别名会让同一路径字面不等，守卫误放）。
 *  目标尚不存在时 realpath 最近存在的祖先再拼回余段——新建的 state-dir 走的正是这条路。 */
function realpathOrSelf(p) {
  try { return fs.realpathSync(p); } catch { /* 不存在，往下 */ }
  const parent = path.dirname(p); const base = path.basename(p);
  if (parent === p) return p;
  return path.join(realpathOrSelf(parent), base);
}

/** 仓内放行：<repo>/.fdeing 本身或其子路径。 */
function inRepoAllowed(repo, dir) {
  const rel = path.relative(repo, dir);
  return rel === '.fdeing' || rel.startsWith('.fdeing' + path.sep);
}

/** 三级择一。显式 stateDir 优先；否则仓根/.fdeing；否则 root/.fdeing。
 *  显式 stateDir 落在仓内（从 root 上溯的 .git 目录之下）且不在 <repo>/.fdeing 下 → 抛 StateDirInRepoError。
 *  无 .git（git archive / 容器副本）时以脚本所在仓根（SCRIPT_REPO）为候选——守卫不因找不到 .git 而整段失效：
 *  此前 repo=null 直接放行，`--state-dir <root>/rt` 在无 git 副本里 rc=0 且目录真落树内。
 *  Without .git (archive / container copy) the script's own repo root is the candidate — the guard must not go silent. */
export function resolveStateDir(root, stateDir) {
  const repo = findRepoRoot(root);
  const guardRoot = repo ?? SCRIPT_REPO; // 无 .git：脚本自身所在的仓根，而非 --root（它常是 toy/ 这类子目录）
  if (stateDir) {
    // realpath：macOS 的 /var → /private/var 这类别名会让「同一路径」字面不等，守卫误放；两边都归一到真实路径
    const dir = realpathOrSelf(path.resolve(stateDir));
    const rel = path.relative(realpathOrSelf(guardRoot), dir);
    const inRepo = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (inRepo && !inRepoAllowed(realpathOrSelf(guardRoot), dir)) {
      throw new StateDirInRepoError(dir, path.join(guardRoot, '.fdeing'));
    }
    return dir;
  }
  return path.join(repo ?? path.resolve(root), '.fdeing');
}

/** --out 落在本体根内、或 --out 本身是符号链接：调用方应拒写并 rc≠0（与 `tools/export.mjs` 同口径）。 */
export class OutInRootError extends Error {
  constructor(out, root) { super(`--out「${out}」落在本体根「${root}」内或是符号链接，拒写：工具只读本体，不写任何被量的文件`); this.code = 'OUT_IN_ROOT'; }
}

/** 运行态目录落在本体根内：调用方应拒写并 rc≠0（与 --out 落 root 内同口径）。
 *  `resolveStateDir` 只拦「进仓」，不拦「进 --root」——仓外 root 下的任意 state-dir 全放行，
 *  于是 `check` 不传 `--out` 时报告仍落进被量根（只新增目录、不覆盖四件，硬线被绕过一半）。 */
export class StateDirInRootError extends Error {
  constructor(dir, root) { super(`--state-dir「${dir}」落在本体根「${root}」内，拒写：工具只读本体，不写任何被量的文件（运行态请放 --root 外，如 /tmp/x）`); this.code = 'STATE_DIR_IN_ROOT'; }
}

/**
 * 从 start 起逐级 statSync 上溯到 /，任一级与 root 同 inode 即 true。
 * 字符串路径在 APFS（大小写不敏感）与 symlink 下永不可靠，而同一目录无论怎么写路径 st_dev/st_ino 都相同。
 * 中间层不存在不降级成字符串比对（mkdir -p 会把它建成 root 内）。
 *
 * 起点先 realpath：此前从字面 dirname 上溯，`stat(字面)` 虽穿透了一跳拿到链接目标的 inode，
 * 下一轮 `path.dirname(字面)` 却回到字面父目录——解析后的父链 `目标 → … → root` 从未被走。
 * 实测：`link → root/sub`，`--out link/report.json` rc=0 且报告真落 root/sub。
 * 先把起点归一到真实路径，后续每一级都是真实父链。目标尚不存在时 realpathOrSelf 取最近存在祖先再拼回，
 * 不存在的那几级 stat 得 null、自然跳过，不妨碍判。 */
function underRoot(start, rootStat) {
  const sameInode = (st) => st.dev === rootStat.dev && st.ino === rootStat.ino;
  let dir = realpathOrSelf(path.resolve(start));
  for (;;) {
    let st;
    try { st = fs.statSync(dir); } catch { st = null; }
    if (st && sameInode(st)) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false; // 到 / 收口
    dir = parent;
  }
}

/** 写报告/写产物的落点守卫：`out` 的任一级祖先目录与 `root` 同 inode，或 `out` 本身是符号链接，即抛 OutInRootError。
 *  `out` 本身按 lstat 判而不解引用：文件级链接的 realpath 在目标不存在时
 *  会回落到字面路径（dangling link），解引用判总有缝——符号链接一律拒，不留「链接恰好指向仓外就放行」的猜测分支。
 *  祖先目录经 underRoot 的 realpath 起点穿透（目录级链接进 root 子目录即拒）；hard link 不是 symlink、lstat 判不出，
 *  写它会覆写同 inode 的正本——本守卫不防，登记为已知限制。 */
export function assertOutOutsideRoot(out, root) {
  const outPath = path.resolve(out);
  let rootStat;
  try { rootStat = fs.statSync(path.resolve(root)); } catch { return outPath; } // 根不存在：交由上层判缺件，此处不拦
  if (underRoot(path.dirname(outPath), rootStat)) throw new OutInRootError(out, root);
  let outLst;
  try { outLst = fs.lstatSync(outPath); } catch { outLst = null; } // 尚不存在：新建件，往下
  if (outLst?.isSymbolicLink()) throw new OutInRootError(out, root);
  return outPath;
}

/** 运行态落点守卫：`dir` 本身或其任一级祖先与 `root` 同 inode 即抛 StateDirInRootError。
 *  只在**真会落盘**的路径上调用（writeReport 的缺省分支 · runWatch）——`verify` / `export` / `next` 不写运行态，不误拦。 */
export function assertStateDirOutsideRoot(dir, root) {
  let rootStat;
  try { rootStat = fs.statSync(path.resolve(root)); } catch { return; }
  if (underRoot(dir, rootStat)) throw new StateDirInRootError(dir, root);
}

/** 仓根：优先从 root 上溯；用于 target 相对路径。 */
export function resolveRepoRoot(root) {
  return findRepoRoot(root) ?? path.resolve(root);
}

/** 持久 JSON 件存在但读不出 / 解析不成 JSON：fail-closed——不得当空集合静默清零。
 *  调用方据 `code === 'STATE_JSON_MALFORMED'` 转自己的不可读结论，禁止回落成空数组 / 空对象。 */
export class StateJsonMalformedError extends Error {
  constructor(file, cause) {
    super(`运行态 JSON 件「${file}」损坏或不可解析（${cause?.message ?? cause}）：拒绝按空集合清零（fail-closed），请备份后重置该 state-dir`);
    this.code = 'STATE_JSON_MALFORMED';
    this.file = file;
    this.cause = cause;
  }
}

/** 持久 JSON 件不是常规文件：符号链接（含悬空链接）/ 目录。fail-closed——
 *  旧实现 readFileSync 撞 ENOENT/EISDIR 一律 catch 返 null，悬空链接被当「缺失」放行（fail-open）。 */
export class StateJsonNotRegularError extends Error {
  constructor(file, reason) {
    super(`运行态 JSON 件「${file}」${reason}：拒绝按空集合清零（fail-closed），请备份后重置该 state-dir`);
    this.code = 'STATE_JSON_NOT_REGULAR';
    this.file = file;
    this.reason = reason;
  }
}

/** 写盘可预见的 OS 失败码：只读 / 权限 / 只读介质 / 磁盘满 / 目标形状不对（目录·祖先为文件·环链·名过长等）。
 *  调用方据此收口为人话错误，不裸抛 Node 栈。 */
export const WRITE_FAIL_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EISDIR', 'EDQUOT', 'ENOTDIR', 'EEXIST', 'ENOENT', 'ELOOP', 'ENAMETOOLONG']);

/** 产物（报告 / 导出 JSON / 骨架件）写盘失败：目录形状 / 权限 / 只读介质等。裸栈透出改为类型化人话错误。 */
export class WriteArtifactError extends Error {
  constructor(file, cause) {
    super(`写盘失败「${file}」（${cause?.code ?? 'UNKNOWN'}）：${cause?.message ?? cause}。请确认目录可写、路径祖先均为目录且磁盘未占满`);
    this.code = 'ARTIFACT_WRITE';
    this.file = file;
    this.cause = cause;
  }
}

/** 持久 JSON 件写盘失败：目录形状 / 权限 / 只读介质等。旧实现裸抛 EISDIR 栈，无人口径。 */
export class StateJsonWriteError extends Error {
  constructor(file, cause) {
    super(`运行态 JSON 件「${file}」写盘失败（${cause?.message ?? cause}）：拒绝覆写既有状态（fail-closed），请备份后重置该 state-dir`);
    this.code = 'STATE_JSON_WRITE';
    this.file = file;
    this.cause = cause;
  }
}

/**
 * 读取 JSON 条目：严格区分「不存在」「非常规文件」「损坏 / 形状不符」。
 * - 文件不存在（首启 / 干净态）→ `{ absent: true }`（sentinel）；
 * - 符号链接（含悬空）/ 目录 / FIFO / socket / 字符或块设备等非常规件 → `StateJsonNotRegularError`；
 * - 存在但不可读或解析失败 → `StateJsonMalformedError`。
 * 类型判定走 lstat（不打开文件）：FIFO/socket 的 `open(2)` 会阻塞到对端，类型在任何读口
 * 之前收口，进程不挂起；无需 O_NONBLOCK 打开探测。
 */
function readJsonEntry(file) {
  let lst;
  try { lst = fs.lstatSync(file); }
  catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { absent: true };
    throw new StateJsonMalformedError(file, e);
  }
  if (lst.isSymbolicLink()) throw new StateJsonNotRegularError(file, '是指向失效或非常规目标的符号链接（fail-open 通道已封）');
  if (lst.isDirectory()) throw new StateJsonNotRegularError(file, '路径是目录而非 JSON 文件（EISDIR）');
  if (!lst.isFile()) throw new StateJsonNotRegularError(file, '是 FIFO / socket / 字符或块设备等非常规文件（fail-closed，未打开读口，不阻塞）');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { throw new StateJsonMalformedError(file, e); }
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) { throw new StateJsonMalformedError(file, e); }
  return { absent: false, value: parsed };
}

/** 读取 JSON：缺失 → null；存在但非常规件 / 损坏 / 形状不符 → 类型化错误。 */
export function readJson(file) {
  const ent = readJsonEntry(file);
  return ent.absent ? null : ent.value;
}

/** 宽松读兼容导出：缺失或损坏都回退 `fallback`。当前仓内调用点为 0（仅为外部旧调用兼容保留导出，仓内不再使用）；
 *  累计红核对 / tick 装载等 fail-closed 路径禁用本函数，必须用 `readJson` 及形状校验 reader。 */
export function readJsonOr(file, fallback) {
  try { const ent = readJsonEntry(file); return ent.absent ? fallback : (ent.value ?? fallback); }
  catch (e) { if (e.code === 'STATE_JSON_MALFORMED' || e.code === 'STATE_JSON_NOT_REGULAR') return fallback; throw e; }
}

/** 读告警数组：缺失 → `[]`；存在但为 JSON null / 损坏 / 非数组 → 抛 StateJsonMalformedError
 *  （fail-closed，不覆写历史）。既有件内容为合法 `null` 属「存在但语义为空」，与首启缺失不同——
 *  不得按空集合清零把累计红抹掉。
 *  元素形状：每个元素须为对象且六键齐（level · gate · evidence · file · msg · since），`evidence` 须为数组——契约见 `watch.mjs` buildAlerts 头注，
 *  此处按契约装载即校验。`level` / `since` 类型不校验（下游只读 `level === 'red'` 与原样透传，不按类型解）。
 *  `[null]` / `[1]` / `[{}]` / 缺键对象此前被原样返回，`watch.mjs` buildAlerts `keyOf` 对非数组 `evidence` 做 `.join`
 *  裸抛 `TypeError`（stdout 0 字节、无人口径）——同一 fail-closed 口径：装载即拒，类型化人话 + rc=1。 */
const ALERT_KEYS = ['level', 'gate', 'evidence', 'file', 'msg', 'since'];
export function readJsonArray(file) {
  const ent = readJsonEntry(file);
  if (ent.absent) return [];
  if (ent.value === null) throw new StateJsonMalformedError(file, new Error('内容为合法 JSON null：既有累计红属「存在但语义为空」，拒绝按空集合清零（fail-closed）'));
  if (!Array.isArray(ent.value)) throw new StateJsonMalformedError(file, new Error(`不是告警数组（got ${typeof ent.value}）`));
  const shapeError = (x) => {
    if (x === null || typeof x !== 'object' || Array.isArray(x)) return `不是告警对象（got ${x === null ? 'null' : Array.isArray(x) ? 'array' : typeof x}）`;
    const missing = ALERT_KEYS.filter((k) => !(k in x));
    if (missing.length) return `缺键 ${missing.join(' · ')}（got 仅 ${Object.keys(x).join(' · ') || '空对象'}）`;
    if (!Array.isArray(x.evidence)) return ` evidence 须为数组（got ${x.evidence === null ? 'null' : typeof x.evidence}）`;
    return null;
  };
  const badIdx = ent.value.findIndex((x) => shapeError(x) !== null);
  if (badIdx >= 0) throw new StateJsonMalformedError(file, new Error(`第 ${badIdx + 1} 个元素${shapeError(ent.value[badIdx])}；每条须为含六键 level · gate · evidence · file · msg · since 的对象，evidence 为数组`));
  return ent.value;
}

/** 读窗口对象：缺失 → `{}`；存在但为 JSON null / 损坏 / 非对象（含数组）→ 抛 StateJsonMalformedError（fail-closed，不覆写历史）。 */
export function readJsonObject(file) {
  const ent = readJsonEntry(file);
  if (ent.absent) return {};
  if (ent.value === null) throw new StateJsonMalformedError(file, new Error('内容为合法 JSON null：既有窗口状态属「存在但语义为空」，拒绝按空对象清零（fail-closed）'));
  if (typeof ent.value !== 'object' || Array.isArray(ent.value)) throw new StateJsonMalformedError(file, new Error(`不是窗口对象（got ${Array.isArray(ent.value) ? 'array' : typeof ent.value}）`));
  return ent.value;
}

/** 写 JSON（建目录 · 原子写：先落同目录 `.tmp-<pid>` 再 rename 覆盖，避免半截文件被下一轮当损坏件）。
 *  目标已是目录（或链接到目录）→ StateJsonWriteError 人话报错，不裸抛 EISDIR 栈。 */
export function writeJson(file, data) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { throw new StateJsonWriteError(file, e); }
  let existing = null;
  try { existing = fs.lstatSync(file); } catch { existing = null; }
  if (existing && existing.isDirectory()) throw new StateJsonWriteError(file, new Error('路径是目录而非 JSON 文件（EISDIR）'));
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }
  catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清理尽力而为 */ }
    if (['EISDIR', 'ENOTDIR', 'EPERM', 'EROFS', 'EACCES', 'EEXIST'].includes(e.code)) throw new StateJsonWriteError(file, e);
    throw e;
  }
}

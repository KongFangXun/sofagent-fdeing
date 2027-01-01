// md 表解析：节标题去编号定位 · 节内多表按表头命中 · 短列诊断 · 返回的 line 为从 1 起算的物理行号
// 判据正本 `tools/lib/gates.mjs`（表定位键 / 短列判法 / 同节多表 / 缺件判红）。
// 效果列状态引用的机读写法（无空格 · 无括号 · 条件进 when）写在 `templates/actions.md` 第 2 节，`extractStateRefs` 按它解析。

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const FOUR = ['objects', 'actions', 'graph', 'verify'];

/** 目标路径越出仓根（`..` / 绝对路径 / 符号链接串到仓外）：类型化错误，避免裸 Error 栈透出。 */
export class RefOutsideRootError extends Error {
  constructor(abs) { super(`target 越出仓根：${abs}`); this.code = 'REF_OUTSIDE_ROOT'; }
}

/** 读文件；不存在返回 null（缺件由调用方判红，行号记 0）。 */
export function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return null;
  }
}

/** 节标题去编号：`## 4. 状态表` → `状态表`；`### 元素行表 · …` 也算（H3）。 */
export function sectionTitle(line) {
  const m = /^#{2,3}\s+(?:\d+(?:\.\d+)*\.?\s*)?(.+?)\s*$/.exec(line);
  return m ? m[1].trim() : null;
}

export const isSep = (l) => /^\|(\s*:?-+:?\s*\|)+\s*$/.test(l);
// 零宽、不可见填充与软连字符（U+200B–200F · U+2060 · U+180E · U+2800 · U+00AD · U+FEFF）不是值：剥掉再 trim，否则「\u200b」伪装成有值绕过 G2。
// 注：U+FE0F（Variation Selector-16，emoji 修饰符）保留不剥——它附着于 emoji 字形，属合法修饰，不算伪装不可见字符。
export const stripInvisible = (s) => (s ?? '').replace(/[\u200B-\u200F\u2060\u180E\u2800\u00AD\uFEFF]/g, '');
const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => stripInvisible(c).trim());

/**
 * 扫出文件里所有表：{ line(表头物理行), section, columns, rows:[{line, cells}] }。
 * 紧随表头的分隔行不计入 rows；空行或非 `|` 行结束一张表。
 */
export function parseTables(lines) {
  const out = [];
  let section = null, sectionLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = sectionTitle(lines[i]);
    if (t) { section = t; sectionLine = i + 1; }
    if (lines[i].startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const columns = cells(lines[i]);
      const rows = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].startsWith('|'); j++) rows.push({ line: j + 1, cells: cells(lines[j]) });
      out.push({ line: i + 1, section, sectionLine, columns, rows });
      i = j - 1;
    }
  }
  return out;
}

/** 短列诊断（actual=被检表头，expected=模板）。缺列 / 多列逐个报名，再比共有列相对顺序；全同返回 null。 */
export function diffColumns(actual, expected) {
  const missing = expected.filter((c) => !actual.includes(c));
  const extra = actual.filter((c) => !expected.includes(c));
  const commonActual = actual.filter((c) => expected.includes(c));
  const commonExpected = expected.filter((c) => actual.includes(c));
  const orderOk = commonActual.every((c, k) => c === commonExpected[k]);
  if (!missing.length && !extra.length && orderOk) return null;
  const parts = [];
  if (missing.length) parts.push(`缺列 ${missing.join(' / ')}`);
  if (extra.length) parts.push(`多列 ${extra.join(' / ')}`);
  if (!orderOk) parts.push('共有列顺序与模板不同');
  return parts.join('；');
}

/**
 * 按 tables.json 的 9 张表在 root 下定位。
 * 返回 Map id → { ...spec, file, found, line, columns, rows, issue }。
 * 节内多表：取表头逐字命中的第一张；不命中的表跳过；同节 ≥2 张命中 → issue='duplicate'。
 * 件缺失 → found=false, line=0, issue='missing-file'；节缺失 → issue='missing-section'。
 */
export function locateTables(root, schema) {
  const cache = new Map();
  const bySection = new Map();
  for (const spec of schema.tables) bySection.set(`${spec.file}#${spec.section}`, spec);

  const result = new Map();
  for (const spec of schema.tables) {
    const key = spec.file;
    if (!cache.has(key)) {
      const lines = readLines(path.join(root, spec.file));
      cache.set(key, { lines, tables: lines ? parseTables(lines) : [] });
    }
    const { lines, tables } = cache.get(key);
    const entry = { ...spec, expected: spec.columns, found: false, line: 0, columns: [], rows: [], issue: null };
    if (!lines) { entry.issue = 'missing-file'; result.set(spec.id, entry); continue; }
    const hits = tables.filter((t) => t.section === spec.section && JSON.stringify(t.columns) === JSON.stringify(spec.columns));
    const near = tables.filter((t) => t.section === spec.section);
    // 重复定义两种形态：① 同节两张表头全同；② 同标题出现在 ≥2 个不同节（sectionLine 不同）——后者不论列是否相同、是否有表头命中的
    const sectionsOfTitle = new Set(near.map((t) => t.sectionLine));
    if (hits.length >= 2 || sectionsOfTitle.size >= 2) {
      entry.issue = 'duplicate';
      entry.line = near[0].line;
      entry.duplicateLines = near.map((h) => h.line);
      entry.duplicateSections = [...sectionsOfTitle];
    } // line 恒为数字
    if (hits.length) {
      const t = hits[0];
      Object.assign(entry, { found: true, line: t.line, columns: t.columns, rows: t.rows });
    } else if (near.length) {
      entry.issue = 'header-mismatch';
      entry.line = near[0].line;
      entry.actual = near[0].columns;
      entry.actualLine = near[0].line;
      entry.rowsNear = near[0].rows; // 供运行期尺子按列名取值（定义期表头红由尺子 A 报）
    } else {
      entry.issue = 'missing-section';
    }
    result.set(spec.id, entry);
  }
  return result;
}

/** 列名取单元格下标；表头已校验过才可调。 */
export const col = (entry, name) => entry.columns.indexOf(name);

/** 占位行：单元格全为「—」（init 骨架 / 无外部系统）。结构门（G1/G2）照判，交叉引用门跳过。 */
export const isPlaceholder = (cells) => cells.length > 0 && cells.every((c) => c === '—');
/** 去占位行的数据行。 */
export const dataRows = (e) => e.rows.filter((r) => !isPlaceholder(r.cells));

/** 门 4 作用对象匹配：最长候选名前缀 + 边界；实例 ID 不参与。返回候选名或 null。 */
export function matchTarget(text, candidateNames) {
  const s = (text || '').trim();
  const sorted = [...candidateNames].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (!s.startsWith(name)) continue;
    const rest = s.slice(name.length);
    if (rest === '' || /^[\s·\-/（(/]/.test(rest)) return name;
  }
  return null;
}

/** 效果列里的状态引用（统一语法）：`(?:<obj>的?)?状态\s*(?:改|改为|置为|设为)\s*[「""]?<state>`
 *  前缀允许「把」；分隔符 `，；、/` 与空白；引号剥离。返回 [{obj|null, state}]；obj 为 null 表示沿用作用对象。
 *  识别的动词：改 · 改为 · 置为 · 设为（a6a/c/d/e/f 形态）。不认的写法不产生引用——G3 会把该状态判无主，不会漏成绿。 */
export function extractStateRefs(effect) {
  const out = [];
  const re = /(?:^|[；;，,、/\s。]|并)(?:把\s*)?(?:([^\s；;，,、/。]+?)的?)?状态\s*(?:改为|置为|设为|改)\s*[「"]?([^「」"'"'"'；;，,、/\s。]+?)[」"」]?(?=$|[；;，,、/。\s]|并)/g;
  let m;
  while ((m = re.exec(effect || ''))) out.push({ obj: m[1] || null, state: m[2] });
  const seen = new Set();
  return out.filter((x) => { const k = `${x.obj ?? ''}·${x.state}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** 效果列禁指代词。 */
export function hasPronoun(effect) {
  return /同上|同前|同左/.test(effect || '');
}

/** 指回 `<件>#<节标题>/<行键>` 解析。 */
export function parseRef(ref) {
  const m = /^`?([a-z]+)#([^/`]+)\/([^`]+)`?$/.exec((ref || '').trim());
  return m ? { file: m[1], section: m[2].trim(), key: m[3].trim() } : null;
}

/** 相对仓根路径，`/` 分隔，禁绝对路径与 `..`。 */
export function relPath(repoRoot, abs) {
  const r = path.relative(repoRoot, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new RefOutsideRootError(abs);
  return r.split(path.sep).join('/');
}

/** 文件 sha256。 */
export function sha256File(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

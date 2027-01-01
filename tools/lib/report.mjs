// 报告与覆盖判定：verdict 四值 · gates_fail 优先 · gates 红 coverage=null · target 相对仓根
// 判据正本即本文件。

import crypto from 'node:crypto';
import { VERSION } from './version.mjs';
import { sha256File, relPath, col } from './md-tables.mjs';

export const BANNER = '结构通过 ≠ 语义通过';

/** 覆盖集合 Q：verify 能力问题清单里答「是」的问题编号集合。 */
export function coverageSet(verifyEntry) {
  const q = [];
  if (!verifyEntry?.found) return q;
  const iQ = col(verifyEntry, '#'), iA = col(verifyEntry, '答得出吗');
  for (const r of verifyEntry.rows) if (r.cells[iA] === '是') q.push(r.cells[iQ]);
  return q;
}

/** verdict：gates_fail 优先；Q=∅ 一律 same；cover = Q′ ⊋ Q 严格超集。返回 {v, regressed}。 */
export function judgeVerdict(gates, baseQ, curQ) {
  if (gates.some((g) => g.status === 'red')) return { v: 'gates_fail', regressed: [] };
  const B = new Set(baseQ ?? []), C = new Set(curQ);
  if (B.size === 0) return { v: 'same', regressed: [] };
  const regressed = [...B].filter((q) => !C.has(q));
  if (regressed.length) return { v: 'regress', regressed };
  const grew = [...C].filter((q) => !B.has(q));
  return { v: grew.length ? 'cover' : 'same', regressed: [] };
}

/** 基线字符串字段可打印性判定（统一口径，不再逐码位打补丁）。
 *  拒：① C0/C1 控制；② 格式/零宽/软连字符/双向控制；③ ASCII 空格外的空白类；
 *  ④ Hangul filler 与私有/代理/未分配码位；⑤ 任意位置组合字符；首尾为空白；空串拒；
 *  ⑥ 裸符号类（\p{So}，含裸 emoji）与替换符 U+FFFD。
 *  放行：正常中文/标点/ASCII 可打印字符；NFC 预合成字形放行，分解形拉丁字母（基字母 + \p{M} 组合符）拒。
 *  Sm 数学符号（→ ± × ÷ ≠ ≤ ≥ ∞ ∑ ∫ 等）整体放行：工具自身 banner 与表头 diff 报文固含「≠」等 Sm 字符，
 *  加拒会自误拒；仅 So 裸符号拒，Sm 不进拒集。
 *  口径说明：基线标识字段（gate/name/status/file/msg/verdict/coverage.q）不承载 emoji 序列；
 *  带 FE0F（VS16）或 ZWJ 的 emoji 标识不在这些字段内出现，遇到即拒。
 *  返回 null=合法，否则人话原因。 */
function textPrintableError(v) {
  if (typeof v !== 'string') return '须为字符串';
  if (v.length === 0) return '空字符串';
  if (/[\u0000-\u001F\u007F-\u009F]/u.test(v)) return '含 C0/C1 控制字符';
  if (/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\u180E\uFEFF\uFE0F\p{Cf}]/u.test(v)) return '含格式/零宽/双向控制字符';
  if (/[\t\n\r\v\f\u2028\u2029]/u.test(v)) return '含 ASCII 空白以外的空白字符';
  if ([...v].some((ch) => /\p{Zs}/u.test(ch) && ch !== ' ')) return '含非 ASCII 空格的空白字符';
  if (/[\u115F\u1160\u3164\uFFA0\u2800\p{Co}\p{Cs}\p{Cn}]/u.test(v)) return '含占位/不可见码位（私有用/代理/未分配）';
  if (/\p{M}/u.test(v)) return '含组合字符（中段/首尾均不得为组合字符）';
  if (/\p{So}/u.test(v) || v.includes('\uFFFD')) return '含裸符号/emoji/替换符码位（标识字段不承载）';
  if (v !== v.trim()) return '首尾含空白';
  return null;
}

/** 基线报告形状校验：与 `buildReport` 产出同形状。返回 null = 合法；否则返回人话原因。
 *  合法基线：非数组非裸值的对象；verdict 为已知裁决；gates 为非空数组且每元素为 {gate,name,status,fail[]}；
 *  coverage 为 null 或含 q 字符串列表的对象；regressed 若存在须为数组；
 *  target 若存在须为对象，每键值为 null 或 {path(本体相对路径, 非绝对/无 .. 段), sha256(64 位小写十六进制)}，条目键集仅 path/sha256。 */
export function baselineShapeError(b) {
  /** 字符串字段可打印且非空（raw 不得含任何不可见/控制/占位码位）。 */
  const strictText = (v) => typeof v === 'string' && textPrintableError(v) === null;
  if (b === null || typeof b !== 'object' || Array.isArray(b)) return '不是基线报告对象（须为 JSON 对象，不能是数组/数字/字符串/裸值）';
  if (!strictText(b.verdict) || !['gates_fail', 'regress', 'cover', 'same'].includes(b.verdict)) return 'verdict 字段缺失或不是已知裁决值（gates_fail/regress/cover/same）';
  if (!Array.isArray(b.gates)) return 'gates 字段不是数组';
  if (b.gates.length === 0) return 'gates 字段为空数组（基线至少须含一个门条目）';
  for (const [i, g] of b.gates.entries()) {
    if (g === null || typeof g !== 'object' || Array.isArray(g)) return `gates[${i}] 不是对象`;
    if (!strictText(g.gate)) return `gates[${i}] 缺 gate 标识字符串`;
    if (!strictText(g.name)) return `gates[${i}] 缺 name 字符串`;
    if (!['green', 'red', 'yellow'].includes(g.status)) return `gates[${i}] status 非法（须 green/red/yellow）`;
    if (!Array.isArray(g.fail)) return `gates[${i}] fail 不是数组`;
    // line 仅展示不参与复算：须为安全整数区间 [0, MAX_SAFE_INTEGER]；-0 数值上等于 0，按 0 放行。
    for (const [j, f] of g.fail.entries()) {
      if (f === null || typeof f !== 'object' || Array.isArray(f)) return `gates[${i}].fail[${j}] 不是对象`;
      if (!strictText(f.file) || !Number.isInteger(f.line) || f.line < 0 || f.line > Number.MAX_SAFE_INTEGER || !strictText(f.msg)) return `gates[${i}].fail[${j}] 缺 file(string)/line(非负安全整数)/msg(string) 字段类型`;
    }
  }
  if (b.coverage !== null && (typeof b.coverage !== 'object' || b.coverage === null || !Array.isArray(b.coverage.q))) return 'coverage 形状非法（须为 null，或含 q 问题编号列表的对象）';
  if (Array.isArray(b.coverage?.q)) {
    for (const [i, q] of b.coverage.q.entries()) if (!strictText(q)) return `coverage.q[${i}] 不是非空字符串`;
  }
  if (b.regressed !== undefined && !Array.isArray(b.regressed)) return 'regressed 字段不是数组';
  // target：四件快照 {path, sha256}；null 表示该件缺失。sha256 与 baseline 字段同口径：64 位小写十六进制，缺失/空串/非 hex 形状非法。
  // 键集收紧：条目只允许 path/sha256 两键，多余键拒；path 为信息字段不解析，拒绝绝对路径与含 .. 越界段的写法。
  if (b.target !== undefined && b.target !== null) {
    if (typeof b.target !== 'object' || Array.isArray(b.target)) return 'target 字段不是对象';
    for (const [k, t] of Object.entries(b.target)) {
      if (t === null) continue;
      if (typeof t !== 'object' || Array.isArray(t)) return `target.${k} 不是对象或 null`;
      const unknown = Object.keys(t).filter((x) => x !== 'path' && x !== 'sha256');
      if (unknown.length) return `target.${k} 含未知键（仅允许 path/sha256）：${unknown.join(',')}`;
      if (Object.keys(t).length !== 2) return `target.${k} 键集须恰为 path/sha256`;
      if (!strictText(t.path)) return `target.${k}.path 不是非空合法路径`;
      if (t.path.startsWith('/') || t.path.split('/').some((seg) => seg === '..')) return `target.${k}.path 为绝对路径或含 .. 越界段（信息字段仅记本体相对路径）`;
      if (typeof t.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(t.sha256)) return `target.${k}.sha256 不是 64 位十六进制摘要`;
    }
  }
  return null;
}

/** verify 报告内 `baseline` 字段形状：须为对象，path 为非空可打印串，sha256 为 64 位小写十六进制。
 *  返回 null=合法，否则人话原因。与 check 路线基线形状校验同口径：不合法不交给文件读取/路径解析，免 TypeError 裸栈。 */
export function baselineFieldError(b) {
  if (b === null || b === undefined) return null; // 无基线：合法
  if (typeof b !== 'object' || Array.isArray(b)) return 'baseline 字段不是对象';
  if (typeof b.path !== 'string' || textPrintableError(b.path) !== null) return 'baseline.path 不是非空合法路径';
  if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) return 'baseline.sha256 不是 64 位十六进制摘要';
  return null;
}

/** 组报告。verdict 恒为字符串，regressed 单列。 */
export function buildReport({ repoRoot, targets, gates, coverage, verdict, regressed, baseReport }) {
  const target = {};
  for (const [k, f] of Object.entries(targets)) target[k] = f ? { path: relPath(repoRoot, f), sha256: sha256File(f) } : null;
  const redCount = gates.filter((g) => g.status === 'red').length;
  return {
    banner: BANNER,
    version: VERSION,
    target,
    gates,
    coverage: redCount ? null : coverage,
    verdict,
    regressed: regressed ?? [],
    baseline: baseReport ? { path: baseReport, sha256: sha256File(baseReport) } : null, // 外部输入，记原值不做相对化
    at: new Date().toISOString(),
    nonce: crypto.randomUUID(),
  };
}

/** 报告首行：banner + verdict + 红黄计数。 */
export function formatHeadline(report) {
  const red = report.gates.filter((g) => g.status === 'red').map((g) => `${g.gate}(${g.fail.length})`);
  const yel = report.gates.filter((g) => g.status === 'yellow').map((g) => `${g.gate}(${g.fail.length})`);
  return `${BANNER} · verdict=${report.verdict} · red=${red.join(',') || '—'} · yellow=${yel.join(',') || '—'}`;
}

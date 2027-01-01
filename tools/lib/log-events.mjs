// 日志解析：标题行 `**<日期>** · <对象> <旧> → <新>` / `· 判 <对象> <问题>`，次行 `时间 · 主体 · 依据`
// 判据正本 `tools/lib/rules.mjs` R1（R1 分母 = 水位线后新增的 ** 标题行；日期接受 \d{4}-\d{2}-\d{2} 与字面 YYYY-MM-DD）。

import fs from 'node:fs';
import { stripInvisible } from './md-tables.mjs';

export const DATE = '(?:\\d{4}-\\d{2}-\\d{2}|YYYY-MM-DD)';
const STATE_RE = new RegExp(`^\\*\\*(${DATE})\\*\\*\\s*·\\s*(\\S+)\\s+(\\S+)\\s*→\\s*(\\S+)\\s*$`);
const JUDGE_RE = new RegExp(`^\\*\\*(${DATE})\\*\\*\\s*·\\s*判\\s+(\\S+)\\s+(.+?)\\s*$`);
const SUB_RE = /^(?:\d{2}:\d{2}|HH:MM)/;

/** 一行是否 `**` 标题候选行（进 R1 分母）。 */
export const isTitleCandidate = (l) => l.startsWith('**');

/** 解析标题行：{ kind:'state'|'judge', date, object, from, to, question } 或 null。 */
export function parseTitle(line) {
  const s = line.trim();
  let m = STATE_RE.exec(s);
  if (m) return { kind: 'state', date: m[1], object: m[2], from: m[3], to: m[4] };
  m = JUDGE_RE.exec(s);
  if (m) return { kind: 'judge', date: m[1], object: m[2], question: m[3] };
  return null;
}

/** 次行 `时间 · 主体 · 依据…` → { time, actor, basis }；不是次行格式返回 null。
 *  三段按「·」**按位**取，不 `filter(Boolean)`：主体格留空（`10:00 ·  · 依据 …`）时旧实现把依据挤进 actor 位，
 *  R3 读到非空「依据 报价 30000」造成假绿。每段先过 `stripInvisible`（与表单元格同口径剥零宽/填充字符）再 trim：
 *  actor 写 `\u200b系统` 或纯 `\u200b` 时，剥后得「系统」/空串，R3 黑名单与判空才真能拦。 */
export function parseSub(line) {
  const s = stripInvisible(line).trim();
  if (!SUB_RE.test(s)) return null;
  const parts = s.split('·').map((p) => p.trim());
  let basis = '';
  const basisIdx = parts.findIndex((p) => /^依据(?:\s|:|：|$)/.test(p));
  if (basisIdx >= 0) {
    basis = parts.slice(basisIdx).join(' · ').replace(/^依据[\s:：]*/, '').trim();
    parts.length = basisIdx; // 依据段之后不属主体位
  }
  return { time: parts[0] ?? '', actor: parts[1] ?? '', basis };
}

/**
 * 全量扫描日志文件。
 * 返回 { events:[{line, kind, object, from, to, question, subLine, actor, basis}],
 *          titleLines:[行号], proseLines:[行号], unparseable:[行号], subLines:[行号] }
 * prose = 非空、非标题候选、非次行的行。
 */
export function scanLog(lines) {
  const events = [], titleLines = [], proseLines = [], unparseable = [], subLines = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], s = raw.trim(), ln = i + 1;
    if (!s) continue;
    if (isTitleCandidate(s)) {
      titleLines.push(ln);
      const ev = parseTitle(s);
      if (!ev) { unparseable.push(ln); continue; }
      const nxt = lines[i + 1] ?? '';
      const sub = parseSub(nxt);
      if (sub) Object.assign(ev, { subLine: ln + 1, ...sub }); // 次行由下方 parseSub 分支统一记入 subLines，此处不重复 push
      events.push({ line: ln, ...ev });
      continue;
    }
    if (parseSub(s)) { subLines.push(ln); continue; }
    proseLines.push(ln);
  }
  return { events, titleLines, proseLines, unparseable, subLines };
}

/** 水位线切片：只看 start 行之后（1 起算，含 start）。前补 start-1 个空串，使 scanLog 返回的 line 仍是文件物理行号。 */
export function sliceFrom(lines, startLine) {
  return startLine > 1 ? [...Array(startLine - 1).fill(''), ...lines.slice(startLine - 1)] : lines;
}

/** 日志文件名：`YYYY-MM.md`（运行期尺子与 watch 共用同一正则）。 */
export const LOG_RE = /^\d{4}-\d{2}\.md$/;
/** 列出目录下的日志文件，按名排序；目录不存在返回 []。 */
export function listLogs(dir) {
  try { return fs.readdirSync(dir).filter((f) => LOG_RE.test(f)).sort(); } catch { return []; }
}

/** R1 比例：0/0 → null（not-measured 灰，不得记 1.0）。 */
export function r1Ratio(titleCount, okCount) {
  return titleCount === 0 ? null : okCount / titleCount;
}

// 运行期 R1–R7（判据正本即本文件 `RULES` 表）。只读日志与本体，不写本体。
// 返回 rules:[{gate:'R1', name, status:'green'|'red'|'yellow'|'grey', fail:[{file,line,msg}], reading}]
// 注意：log-events.parseTitle 需带出 date；R6 的 dailyStateCount 读 ev.date。

import fs from 'node:fs';
import path from 'node:path';
import { readLines, locateTables } from './md-tables.mjs';
import { scanLog, sliceFrom, r1Ratio, listLogs } from './log-events.mjs';

const RULES = [
  ['R1', '日志可解析'], ['R2', '状态闭合'], ['R3', '主体可定位'], ['R4', '判定有据'],
  ['R5', '规则有拦'], ['R6', '速率逼近上限'], ['R7', '对象冷却'],
];
const newRule = (id) => ({ gate: id, name: RULES.find((r) => r[0] === id)[1], status: 'green', fail: [], reading: null });
const RANK = { green: 0, grey: 1, yellow: 2, red: 3 };
function mark(r, status, file, line, msg) {
  if (RANK[status] > RANK[r.status]) r.status = status;
  r.fail.push({ file, line, msg });
}

const DAY = 86400000;
const dateMs = (d) => Date.parse(`${d}T00:00:00Z`);
const isRealDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
const DEFAULT_RATE_LIMIT = 10;

/** `--rate-limit` 用法错：只收十进制正数（整数或小数，无前导零、不超上界）；hex/binary 前缀、前后空白混写、NaN/Infinity/≤0 一律拒，不静默回落缺省。
 *  调用方把 code=USAGE 转 rc=2。 */
export class RateLimitError extends Error {
  constructor(raw) { super(`--rate-limit「${raw}」须为大于 0 的十进制正数（无前导零、≤ 1000000 的整数或小数）`); this.code = 'USAGE'; }
}
const DECIMAL = /^(0|([1-9]\d*))(\.\d+)?$/;
const RATE_LIMIT_MAX = 1_000_000;
export function parseRateLimit(raw) {
  if (raw === undefined || raw === null) return undefined;
  const s = String(raw);
  if (!DECIMAL.test(s)) throw new RateLimitError(raw);
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > RATE_LIMIT_MAX) throw new RateLimitError(raw);
  return n;
}

/** ISO 8601 校验：收 `YYYY-MM-DD` 与 `YYYY-MM-DDTHH:mm:ss[.sss][Z|±HH:mm]`；拒人读串（如 `Nov 1 2026`）。
 *  严格日历：正则捕获年/月/日后构造 UTC 日期逐项回等，拒滚月越界（2026-02-30 / 2026-04-31 / 2025-02-29）；
 *  时/分/秒范围严核（24:00、60 分等拒）；闰年 2024-02-29 放行。 */
const ISO8601 = /^(\d{4})-(\d{2})-(\d{2})(T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;
export function isIso8601(s) {
  if (typeof s !== 'string') return false;
  const m = ISO8601.exec(s);
  if (!m) return false;
  const year = +m[1], month = +m[2], day = +m[3];
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return false;
  if (m[5] !== undefined && (+m[5] > 23 || +m[6] > 59 || +m[7] > 59)) return false;
  return !Number.isNaN(Date.parse(s));
}

/**
 * 跑 R1–R7。
 * @param opts { root, logsDir?, watermark?, now?, rateLimit?, schema? }
 *   watermark = { [file]: 已处理行数 }；缺省全量。now = 'YYYY-MM-DD'（R7 基准日，可注入）。
 */
export function runRules({ root, logsDir = path.join(root, 'logs'), watermark = {}, now, rateLimit = DEFAULT_RATE_LIMIT, schema, excludeLines = {} }) {
  const R = Object.fromEntries(RULES.map(([id]) => [id, newRule(id)]));
  const files = listLogs(logsDir);
  if (!files.length) { for (const id of Object.keys(R)) mark(R[id], 'grey', 'logs/', 0, '无日志文件'); return RULES.map(([id]) => R[id]); }

  // 状态表 / 候选表：对象列 = 候选名；候选表「真实实例」列做实例 ID → 候选名映射（日志写实例 ID）。
  // 运行期尺子按列名取值，表头短列时仍可读（定义期表头红由尺子 A 报，此处不重复判）。
  const L = schema ? locateTables(root, schema) : null;
  const S = L?.get('objects.states'), C = L?.get('objects.candidates');
  const pick = (e, name) => (e?.found ? e.columns.indexOf(name) : (e?.actual ?? []).indexOf(name));
  const rowsOf = (e) => e?.found ? e.rows : (e?.actualLine ? (e.rowsNear ?? []) : []);
  const stateSet = new Set(), instToCand = new Map();
  const iObj = pick(S, '对象'), iSt = pick(S, '状态'), iCand = pick(C, '候选名称'), iInst = pick(C, '真实实例');
  for (const r of rowsOf(S)) if (iObj >= 0 && iSt >= 0) stateSet.add(`${r.cells[iObj]}·${r.cells[iSt]}`);
  for (const r of rowsOf(C)) if (iCand >= 0 && iInst >= 0) instToCand.set(r.cells[iInst], r.cells[iCand]);

  // ── 收集 ──
  const events = [];
  let totalNew = 0, totalOk = 0, maxRun = 0, run = 0;
  const prose = [];
  for (const file of files) {
    const lp = path.join(logsDir, file);
    let logOk = false;
    try { logOk = fs.statSync(lp).isFile(); if (logOk) fs.accessSync(lp, fs.constants.R_OK); } catch { logOk = false; }
    if (!logOk) { mark(R.R1, 'red', file, 0, '日志分片存在但不可读或不是常规文件（I/O 失败不按空日志放行）'); continue; }
    const rawLines = readLines(lp) ?? [];
    const ex = excludeLines[file];
    const lines = ex && ex.length ? rawLines.map((l, idx) => ex.includes(idx + 1) ? '' : l) : rawLines;
    const wm = watermark[file] ?? 1;
    const scan = scanLog(sliceFrom(lines, wm));
    totalNew += scan.titleLines.length; totalOk += scan.events.length;
    let prevT = null;
    for (const t of scan.titleLines) {
      if (scan.events.some((e) => e.line === t)) run = 0;
      else { run = (prevT !== null && t === prevT + 1) ? run + 1 : 1; maxRun = Math.max(maxRun, run); }
      prevT = t;
    }
    for (const p of scan.proseLines) prose.push(`${file}:${p}`);
    for (const ev of scan.events) events.push({ ...ev, file, date: ev.date });
  }

  // ── R2 / R3 / R4 逐事件 ──
  // R2 fail-open 封口：状态集合读不出来（状态表缺件 / 表头不匹配 / 无数据行）而日志里有状态事件时，
  // 「量不到」不是「没问题」——旧实现 `&& stateSet.size` 直接整条跳过并记绿。R1 的 0/0 有灰档，R2 也必须出声：记红（rc≠0）。
  const stateEvents = events.filter((ev) => ev.kind === 'state');
  if (stateEvents.length && !stateSet.size) {
    const first = stateEvents[0];
    mark(R.R2, 'red', first.file, first.line, `状态集合为空（状态表缺件 / 表头≠模板 / 无数据行）→ R2 无法判定，${stateEvents.length} 条状态事件未闭合校验`);
  }
  for (const ev of events) {
    if (ev.kind === 'state' && stateSet.size) {
      const owner = stateSet.has(`${ev.object}·${ev.to}`) ? ev.object : instToCand.get(ev.object);
      if (!owner || !stateSet.has(`${owner}·${ev.to}`))
        mark(R.R2, 'red', ev.file, ev.line, `迁移到未登记状态「${ev.object} ${ev.from} → ${ev.to}」`);
    }
    if (!ev.actor || ['系统', '—', '未知'].includes(ev.actor)) mark(R.R3, 'red', ev.file, ev.subLine ?? ev.line, `主体「${ev.actor ?? ''}」不可定位`);
    if (ev.kind === 'judge' && !ev.basis) mark(R.R4, 'red', ev.file, ev.subLine ?? ev.line, '判事件次行无依据');
  }

  // ── R1 ──
  const ratio = r1Ratio(totalNew, totalOk);
  R.R1.reading = ratio;
  if (ratio === null) mark(R.R1, 'grey', 'logs/', 0, '无新增标题行 → not-measured（不记 1.0）');
  else if (ratio < 0.99) mark(R.R1, 'red', 'logs/', 0, `解析率 ${ratio.toFixed(3)} < 0.99（${totalOk}/${totalNew}）`);
  if (maxRun >= 50) mark(R.R1, 'red', 'logs/', 0, `连续 ${maxRun} 行不可解析 ≥ 50`);
  if (prose.length) { const first = prose[0], last = prose[prose.length - 1]; mark(R.R1, 'yellow', first.split(':')[0], parseInt(first.split(':')[1], 10), `散文 ${prose.length} 行不进分母（首 ${first} · 末 ${last}）`); }

  // ── R5 规则有拦：同一对象事件 ≥ 20 且次行无「拒」→ 黄 ──
  const perObject = new Map();
  for (const ev of events) {
    const o = perObject.get(ev.object) ?? { n: 0, reject: 0 };
    o.n++;
    if (/拒/.test(ev.basis ?? '') || /拒/.test(ev.question ?? '')) o.reject++;
    perObject.set(ev.object, o);
  }
  for (const [obj, o] of perObject) if (o.n >= 20 && o.reject === 0) mark(R.R5, 'yellow', 'logs/', 0, `对象「${obj}」事件 ${o.n} 次、拒因 0`);

  // ── R6 速率：日状态变更 / 上限 ≥ 0.8 → 黄 ──
  const daily = new Map();
  for (const ev of events) if (ev.kind === 'state' && ev.date) daily.set(ev.date, (daily.get(ev.date) ?? 0) + 1);
  R.R6.reading = Object.fromEntries(daily);
  for (const [d, n] of daily) if (n / rateLimit >= 0.8) mark(R.R6, 'yellow', 'logs/', 0, `${d} 状态变更 ${n}/${rateLimit} ≥ 80%`);

  // ── R7 冷却：30 天无事件 → 灰（基准日可注入；占位日期跳过；日志里的实例 ID 归到候选名）──
  const today = now ?? new Date().toISOString().slice(0, 10);
  if (isRealDate(today) && events.length) {
    const last = new Map();
    for (const ev of events) if (isRealDate(ev.date)) { const o = instToCand.get(ev.object) ?? ev.object; last.set(o, Math.max(last.get(o) ?? 0, dateMs(ev.date))); }
    const objs = stateSet.size ? [...new Set([...stateSet].map((k) => k.split('·')[0]))] : [...last.keys()];
    for (const obj of objs) { const l = last.get(obj); if (l !== undefined && dateMs(today) - l > 30 * DAY) mark(R.R7, 'grey', 'logs/', 0, `对象「${obj}」${Math.round((dateMs(today) - l) / DAY)} 天无事件`); }
  }

  return RULES.map(([id]) => R[id]);
}

export { RULES, DEFAULT_RATE_LIMIT };

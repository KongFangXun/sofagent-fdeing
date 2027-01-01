// watch：增量观测 + 落盘（`tools/lib/rules.mjs` · 本文件）。只读日志与本体，不写本体。
// - 事件解析复用 log-events.scanLog（与 runRules 同一套解析器，不另造）
// - 水位线：window.json.watermarks[file] = 已处理完的最后一行物理行号 + 1（即下次起始行）
//   sliceFrom(lines, wm) 从 wm 行起扫；wm=1 即全量。推进到「已处理完行尾」= 一个事件的次行也算处理完。
// - --once：全量重建，不推水位；常驻：每 tick 增量 + 推水位
// 返回 { rules, delta:[新事件], state: {eventsTotal, watermarks} }

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readLines } from './md-tables.mjs';
import { scanLog, sliceFrom, listLogs } from './log-events.mjs';
import { runRules } from './rules.mjs';
import { readJsonObject, readJsonArray, writeJson, assertStateDirOutsideRoot, assertOutOutsideRoot, StateJsonMalformedError, StateJsonNotRegularError, StateJsonWriteError } from './state-dir.mjs';

/** 文件内容指纹：同名分片原地重写（含同长度换内容）时指纹变，水位线据此全量重扫，红事件不被吞。 */
const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
/** realpath 归一：符号链接别名下同一 root 字面不等；装载 state 时按真实路径判是否跨 root。 */
const realOrSelf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** 规范化事件（本文件）：{at, kind, object, from, to, actor, basis, raw_line}；at 取日志日期（占位则记原值）。 */
function normalize(ev, file, raw) {
  return {
    at: ev.date ?? null,
    kind: ev.kind,
    object: ev.object,
    from: ev.from ?? null,
    to: ev.to ?? null,
    actor: ev.actor ?? null,
    basis: ev.basis ?? null,
    raw_line: raw,
    file, line: ev.line,
  };
}

/** 增量扫一个文件：从 wm 行起，返回 { events(规范化), nextWm }。
 *  nextWm = 文件总行数 + 1（本 tick 看到的所有行——事件行、次行、坏标题行、散文、空行——都算已处理；
 *  坏标题行 / 散文已在 R1 记黄，推过它们才不会每 tick 重复报）。文件缩短（轮转）→ 重置为 1 全量。 */
function scanIncremental(lines, wm) {
  let physical = lines.length; if (lines.length && lines[lines.length - 1] === '') physical--;
  if (wm > physical + 1) wm = 1; // 文件被截断/轮转，重扫
  const scan = scanLog(sliceFrom(lines, wm));
  const events = [];
  for (const ev of scan.events) events.push(normalize(ev, null, (lines[ev.line - 1] ?? '').trim()));
  // 末尾连续无次行（actor 为空）的孤立标题段整段不推：下次从段首重扫，防首行漏水位被永久跳过。
  let heldStart = physical + 1;
  for (let k = events.length - 1; k >= 0; k--) {
    const e = events[k];
    if (e.line === heldStart - 1 && e.actor === null) heldStart = e.line; else break;
  }
  const held = heldStart <= physical;
  const nextWm = held ? heldStart : physical + 1;
  const heldLines = held ? Array.from({ length: physical - heldStart + 1 }, (_, i) => heldStart + i) : [];
  return { events: events.filter((e) => e.line < heldStart), nextWm, heldLine: held ? heldStart : null, heldLines };
}

/** 滚动窗口（本文件）：每对象状态分布 · 每动作触发与拒因计数 · 每类告警计数 · R1 水位线。 */
function buildWindow(prev, delta, rules, nowIso) {
  const w = prev && prev.objects ? prev : { objects: {}, actions: {}, alerts: {}, watermarks: prev?.watermarks ?? {} };
  for (const e of delta) {
    const o = (w.objects[e.object] ??= { count: 0, states: {} });
    o.count++;
    if (e.kind === 'state' && e.to) o.states[e.to] = (o.states[e.to] ?? 0) + 1;
    if (e.kind === 'judge') o.judges = (o.judges ?? 0) + 1;
    const key = e.kind === 'judge' ? `判 ${e.object}` : `${e.object} ${e.from} → ${e.to}`;
    const a = (w.actions[key] ??= { fired: 0, rejected: 0 });
    a.fired++;
    if (/拒/.test(e.basis ?? '')) a.rejected++;
  }
  for (const r of rules) w.alerts[r.gate] = { [r.status]: r.fail.length };
  w.at = nowIso;
  return w;
}

/** 告警（本文件）：{level: red|yellow, gate, evidence:[行号], file, msg, since}。累计未消除集合：
 *  本 tick 命中的保留 since；上一 tick 有、本 tick未命中的原样保留（未消除）；grey 不进本文件（只在 window.alerts 计数）。
 *  v1.0 无自动消除，reset state-dir 清零。 */
function buildAlerts(prev, rules, nowIso) {
  const keyOf = (a) => `${a.gate}|${a.file ?? ''}|${(a.evidence ?? []).join(',')}`;
  const prevMap = new Map((prev ?? []).filter((a) => a.level !== 'grey').map((a) => [keyOf(a), a]));
  const out = [];
  for (const r of rules) {
    if (r.status === 'grey') continue;
    for (const f of r.fail) {
      const key = `${r.gate}|${f.file}|${f.line}`;
      const since = prevMap.get(key)?.since ?? nowIso;
      out.push({ level: r.status, gate: r.gate, evidence: [f.line], since, file: f.file, msg: f.msg });
    }
  }
  const hit = new Set(out.map(keyOf));
  for (const [key, a] of prevMap) if (!hit.has(key)) out.push(a); // 未消除
  return out;
}

/**
 * 跑一次 watch。
 * @param opts { root, logs?, stateDir, now?, rateLimit?, once?: boolean, intervalMs? }
 *   once=true：全量（忽略水位），不推；否则增量 + 推。
 * @param onTick 可选回调 (rules, delta) => void，常驻模式每 tick 调用。
 * 返回 { rules, delta, stateDir, stop? }；常驻模式返回 stop() 清 interval。
 */
export function runWatch(opts, onTick) {
  const { root, logs, stateDir, once = false } = opts;
  // 硬线：工具只读本体，不写任何被量的文件——运行态目录落 --root 内即拒（与 --out 落 root 内同口径）。
  // 守卫在 mkdir / 写盘之前，拒写时 root 内零新增。
  assertStateDirOutsideRoot(stateDir, root);
  const logsDir = logs ? path.resolve(logs) : path.join(path.resolve(root), 'logs');
  const files = listLogs(logsDir);
  const schema = opts.schema ?? JSON.parse(fs.readFileSync(new URL('../../handbook/schema/tables.json', import.meta.url), 'utf8'));
  // tick 装载 fail-closed：缺失（首启/干净态）回空对象/空数组；存在但损坏 / 非常规文件 / 形状不符
  // 一律抛类型化错误，在任何写盘之前中断——不得把截断的累计红当空集合重写覆盖（装载侧 fail-closed）。
  const prevWindow = readJsonObject(path.join(stateDir, 'window.json'));
  const prevAlerts = readJsonArray(path.join(stateDir, 'alerts.json'));
  // 跨 root 隔离：state 记了上一个 root 的真实路径；换 root 后旧水位 / 旧累计红不沿用，按新 root 起算——
  // 否则别的根留下的未消除红会让干净根在 SIGINT 时判 rc=1（陈旧红串 root）。
  // 缺 root 字段的旧态/手工态视为不可信：一并按 stale 丢弃，不沿用旧水位与旧红。
  const rootReal = realOrSelf(path.resolve(root));
  const staleRoot = !prevWindow.root || prevWindow.root !== rootReal;
  const freshWindow = staleRoot ? {} : prevWindow;
  const freshAlerts = staleRoot ? [] : prevAlerts;
  const watermarks = once ? {} : (freshWindow.watermarks ?? {});
  const fingerprints = { ...(freshWindow.fingerprints ?? {}) };

  // 1) 增量事件（与 rules 同解析器）
  let delta = [];
  const nextWm = { ...watermarks };
  const rulesWm = {};
  const excludeLines = {};
  const fullRescanFiles = new Set();
  for (const f of files) {
    const lp = path.join(logsDir, f);
    const lines = readLines(lp);
    // 已列出分片读取失败（如被替换为同名目录）：不按 [] 重扫覆盖台账，在任何三件写盘前 fail-closed 抛类型化错误（入口转 rc=1）
    if (lines === null) throw new StateJsonMalformedError(lp, new Error('日志分片不可读或不是常规文件（I/O 读取失败），拒绝按空日志重扫覆盖台账'));
    // 物理行序列（保留内部空行，仅去 split('\n') 末尾那一个换行伪影空串）：判前缀用它，已消费空行被填入次行可识别为改写。
    const phys = lines.length && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
    const cur = fingerprint(phys.join('\n'));
    const stored = fingerprints[f];
    // 指纹变即有改动：物理行数缩短 = 截断；否则逐行比对旧物理行前缀——
    // 前缀原样保留才是纯追加（沿用水位）；前缀被改写（含空行原位补次行）回水位全量重扫，不吞旧红。
    let rewritten = false;
    if (stored && stored.fp !== cur) {
      rewritten = phys.length < stored.nlen || fingerprint(phys.slice(0, stored.nlen).join('\n')) !== stored.fp;
    }
    const wm = (!once && rewritten) ? 1 : (once ? 1 : (watermarks[f] ?? 1));
    rulesWm[f] = wm;
    if (once) {
      // --once 是一次性全量快照：按全量 scanLog 收全部事件（含末尾孤立标题），不给 runRules 传 heldLines 掩码。
      // 常驻 scanIncremental 末行保留与 excludeLines 机制不动（常驻宽限策略另行处理，不在此处改动）。
      for (const ev of scanLog(lines).events) delta.push(normalize(ev, f, (lines[ev.line - 1] ?? '').trim()));
    } else {
      const r = scanIncremental(lines, wm);
      for (const e of r.events) e.file = f;
      delta.push(...r.events);
      if (r.heldLines && r.heldLines.length) excludeLines[f] = r.heldLines;
      if (rewritten) fullRescanFiles.add(f);
      nextWm[f] = r.nextWm;
    }
    fingerprints[f] = { fp: cur, n: lines.length, nlen: phys.length };
  }

  // 2) 规则：--once 全量；常驻增量（分母 = 本 tick 新增标题行；重写分片按回退后的水位全量进规则）
  const rules = runRules({ root: path.resolve(root), logsDir, watermark: once ? {} : rulesWm, now: opts.now, rateLimit: opts.rateLimit, schema, excludeLines });

  // 3) 落盘——三个落盘件逐一过 assertOutOutsideRoot：state-dir 目录本身在 root 外（上方已判），
  //    但目录内的单个文件可以是指向 root 正本的符号链接——`window.json → root/verify.md` 此前覆写而 rc=0。
  const nowIso = new Date().toISOString();
  for (const name of ['events.jsonl', 'window.json', 'alerts.json']) assertOutOutsideRoot(path.join(stateDir, name), root);
  try { fs.mkdirSync(stateDir, { recursive: true }); } catch (e) { throw new StateJsonWriteError(stateDir, e); }
  // --once 全量重建 → 覆盖写（连跑不翻倍）；常驻增量 → 追加
  const evFile = path.join(stateDir, 'events.jsonl');
  // 内容键仅供无行号旧台账回落兜底；正常增量合并按下方 evIdentity（文件+物理行号）去重/替换，不用内容键吞跨行同文新事件。
  const evKey = (e) => [e.file, e.at, e.kind, e.object, e.from, e.to, e.actor, e.basis, e.raw_line].join('|');
  // 稳定身份：文件 + 物理行号。同一条事件被改写（basis/措辞变动）后重扫，按身份剔除旧台账条目，不留陈旧；
  // 不同物理行的两条事件即使内容相近也不互相替换。缺行号的旧台账件回落完整内容键，避免误删。
  const evIdentity = (e) => (e.line !== undefined ? `${e.file}|${e.line}` : evKey(e));
  // events.jsonl 装载 fail-closed：与 window/alerts 同口径，损坏行或非普通文件抛类型化错误中断于写盘之前，不吞行覆写历史。
  const readLedger = () => {
    let lst = null;
    try { lst = fs.lstatSync(evFile); }
    catch (e) { if (e.code === 'ENOENT') return []; throw new StateJsonMalformedError(evFile, e); }
    if (lst.isSymbolicLink() || !lst.isFile()) throw new StateJsonNotRegularError(evFile, lst.isDirectory() ? '路径是目录而非 JSONL 文件（EISDIR）' : '不是常规 JSONL 文件（软链或特殊文件）');
    let txt;
    try { txt = fs.readFileSync(evFile, 'utf8'); } catch (e) { throw new StateJsonMalformedError(evFile, e); }
    const rows = [];
    for (const [idx, l] of txt.split('\n').entries()) {
      if (!l.trim()) continue;
      let v;
      try { v = JSON.parse(l); } catch (e) { throw new StateJsonMalformedError(evFile, new Error(`第 ${idx + 1} 行不是合法 JSON（${e.message}）`)); }
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new StateJsonMalformedError(evFile, new Error(`第 ${idx + 1} 行不是 JSON 对象`));
      rows.push(v);
    }
    return rows;
  };
  // 跨 root 隔离：staleRoot 时旧根 events 不并入新根台账（与 window/alerts 同步丢弃）。
  const existing = staleRoot ? [] : readLedger();
  let ledgerEvents;
  if (once) {
    // --once 台账只由本次 listLogs 全量扫描结果重建覆盖：已删分片 / 换 root / 换 --logs 的旧分片不残留，连跑幂等。
    ledgerEvents = [...delta].sort((a, b) => String(a.file).localeCompare(String(b.file)) || (a.line ?? 0) - (b.line ?? 0));
  } else {
    // 按稳定物理身份（evIdentity = 文件+物理行号；无行号回落 evKey）合并：同物理行原位改写替换旧条目，
    // 纯追加的新物理行即使内容逐字相同也是新身份正常入账；fullRescanFiles 直接用本次重扫 delta 重建该文件（先不预滤）。
    const freshMap = new Map();
    for (const e of delta) freshMap.set(evIdentity(e), e);
    const fresh = [...freshMap.values()];
    const freshIdents = new Set(freshMap.keys());
    const kept = existing.filter((x) => !fullRescanFiles.has(x.file) && !freshIdents.has(evIdentity(x)));
    ledgerEvents = [...kept, ...fresh].sort((a, b) => String(a.file).localeCompare(String(b.file)) || (a.line ?? 0) - (b.line ?? 0));
  }
  const evText = ledgerEvents.map((e) => JSON.stringify(e)).join('\n') + (ledgerEvents.length ? '\n' : '');
  // 原子写（tmp + rename），失败包成 STATE_JSON_WRITE 由入口人话收口 rc=1，不裸抛 EISDIR/权限栈。
  const tmpEv = `${evFile}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmpEv, evText); fs.renameSync(tmpEv, evFile); }
  catch (e) { try { fs.rmSync(tmpEv, { force: true }); } catch { /* 清理尽力 */ } throw new StateJsonWriteError(evFile, e); }
  // 窗口对象/动作计数按去重后的全量台账 ledgerEvents 重算：回水位全量重扫分片时 delta 含历史事件，不累加 prev 防双计。
  const window = buildWindow(null, ledgerEvents, rules, nowIso);
  window.watermarks = once ? (freshWindow.watermarks ?? {}) : nextWm; // --once 不推水位；staleRoot 换根时 freshWindow 为空即清零，不带旧 root 水位
  window.fingerprints = fingerprints;
  window.root = rootReal;
  window.mode = once ? 'once' : 'incremental';
  window.deltaEvents = delta.length;
  writeJson(path.join(stateDir, 'window.json'), window);
  writeJson(path.join(stateDir, 'alerts.json'), buildAlerts(freshAlerts, rules, nowIso));
  const eventsTotal = ledgerEvents.length;
  return { rules, delta, stateDir, state: { eventsTotal, watermarks: window.watermarks, mode: window.mode } };
}

/** 常驻：每 intervalMs 一 tick，返回 stop()。Ctrl-C 由调用方注册 process.on('SIGINT')。
 *  tick 内抛错（装载侧 fail-closed 类型化错误）→ 清 interval，交 `opts.onError` 收口，不让裸栈从 interval 回调冒出。 */
export function startWatch(opts, onTick) {
  const ms = opts.intervalMs ?? 2000;
  let timer = null;
  const tick = () => { const r = runWatch(opts, onTick); onTick?.(r.rules, r.delta, r); return r; };
  const safeTick = () => {
    try { return tick(); }
    catch (e) {
      if (timer) clearInterval(timer);
      opts.onError?.(e);
      throw e;
    }
  };
  safeTick();
  timer = setInterval(safeTick, ms);
  return { stop: () => clearInterval(timer), timer };
}

export { scanIncremental, buildWindow, buildAlerts };

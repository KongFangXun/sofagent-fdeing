#!/usr/bin/env node
// 尺子 B：运行期 R1–R7 + --selftest + --version
// 用法：node tools/check-events.mjs --root <本体根> [--logs <dir>] [--now YYYY-MM-DD] [--rate-limit N] [--watermark <window.json>]
//      node tools/check-events.mjs --selftest | --version
// 退出码：0 无红 · 1 有红（R1–R4）· 2 用法错误。黄/灰不拦。
// 判据正本：`tools/lib/rules.mjs` R1–R7

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './lib/version.mjs';
import { runRules, parseRateLimit, isIso8601 } from './lib/rules.mjs';
import { BANNER } from './lib/report.mjs';
import { selftest } from './lib/selftest-events.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = path.join(path.resolve(HERE, '..'), 'handbook', 'schema', 'tables.json');

function usage(msg) { if (msg) console.error(`✗ ${msg}`); console.error('用法：check-events --root <dir> [--logs <dir>] [--now YYYY-MM-DD] [--rate-limit N] [--watermark <window.json>] | --selftest | --version'); throw Object.assign(new Error(msg || 'usage'), { code: 'USAGE' }); }

/** 解析 argv：未消费的位置参数 → rc=2；`--selftest` / `--version` 不带尾随参数。
 *  旧实现把位置参数静默收进 `a._` 后无视——`--root toy extra-bogus-arg` / `--version extra-bogus-arg` 均静默 rc=0 判绿。
 *  另有三份 parseArgs（`fdeing.mjs` · `export.mjs` · `check-ontology.mjs`），错误处理各异，合并待办。 */
export function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (['--root', '--logs', '--now', '--rate-limit', '--watermark'].includes(k)) { const v = argv[++i]; if (v === undefined || v.startsWith('--')) usage(`${k} 缺值`); a[k.slice(2)] = v; }
    else if (['--selftest', '--version'].includes(k)) {
      if (a[k.slice(2)]) usage(`--${k.slice(2)} 重复`);
      a[k.slice(2)] = true;
      if (i + 1 < argv.length) usage(`--${k.slice(2)} 不接受尾随参数「${argv[i + 1]}」`);
    }
    else if (k.startsWith('--')) usage();
    else a._.push(k);
  }
  if (a._.length) usage(`多余参数「${a._[0]}」`);
  return a;
}

/** 读取 --watermark 窗口件：读失败（ENOENT/EISDIR/EACCES 等）/ 畸形 JSON / 非对象形状统一抛 WATERMARK_UNUSABLE，
 *  人话含路径与原因，不出裸栈；与 baseline 路线 fail-closed 同口径，命名按 watermark 语义。 */
function readWatermark(file) {
  const p = path.resolve(file);
  let text;
  try { text = fs.readFileSync(p, 'utf8'); }
  catch (e) {
    const bad = new Error(`--watermark「${p}」读入失败（${e.code ?? 'EIO'}）：${e.message}`);
    bad.code = 'WATERMARK_UNUSABLE';
    throw bad;
  }
  let w;
  try { w = JSON.parse(text); }
  catch (e) {
    const bad = new Error(`--watermark「${p}」不是合法 JSON：${e.message}`);
    bad.code = 'WATERMARK_UNUSABLE';
    throw bad;
  }
  if (w === null || typeof w !== 'object' || Array.isArray(w)) {
    const bad = new Error(`--watermark「${p}」形状非法：须为窗口对象（含可选 watermarks 映射），不能是数组/数字/字符串/裸值`);
    bad.code = 'WATERMARK_UNUSABLE';
    throw bad;
  }
  if (w.watermarks !== undefined && (typeof w.watermarks !== 'object' || w.watermarks === null || Array.isArray(w.watermarks))) {
    const bad = new Error(`--watermark「${p}」形状非法：watermarks 字段须为 文件→行数 的映射对象`);
    bad.code = 'WATERMARK_UNUSABLE';
    throw bad;
  }
  return w;
}

/** 跑一次。返回 { rules, events }。 */
export function checkOnce({ root, logs, now, rateLimit, watermark }) {
  root = path.resolve(root);
  const schema = JSON.parse(fs.readFileSync(SCHEMA, 'utf8'));
  let wm = {};
  if (watermark) { const w = readWatermark(watermark); wm = w.watermarks ?? w ?? {}; }
  const rules = runRules({ root, logsDir: logs ? path.resolve(logs) : path.join(root, 'logs'), watermark: wm, now, rateLimit, schema });
  return { rules };
}

export function printRules(rules) {
  console.log(BANNER);
  for (const r of rules) {
    const tag = { green: '✓', red: '✗', yellow: '⚠', grey: '○' }[r.status];
    const reading = r.gate === 'R1' && r.reading !== null ? ` · R1=${r.reading.toFixed(3)}` : r.gate === 'R6' && r.reading && Object.keys(r.reading).length ? ` · 日计数=${JSON.stringify(r.reading)}` : '';
    console.log(`  ${tag} ${r.gate} ${r.name}${reading}`);
    for (const f of r.fail) console.log(`      ${f.file}:${f.line} · ${f.msg}`);
  }
  return rules.some((r) => r.status === 'red') ? 1 : 0;
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.version) { console.log(VERSION); return 0; }
  if (a.selftest) return selftest();
  if (!a.root) usage();
  let rootIsDir = false;
  try { rootIsDir = fs.statSync(a.root).isDirectory(); } catch { rootIsDir = false; }
  if (!rootIsDir) { console.error(`✗ --root「${path.resolve(a.root)}」不存在或不是目录，无法量日志`); return 2; }
  let rateLimit;
  try { rateLimit = parseRateLimit(a['rate-limit']); }
  catch (e) { if (e.code === 'USAGE') { console.error(`✗ ${e.message}`); return 2; } throw e; }
  // --now 与 watch/export 同口径：同一 isIso8601 校验，拒 Date.parse 宽松接受的人读串（如 Nov 1 2026）。
  if (a.now !== undefined && !isIso8601(a.now)) { console.error(`✗ --now「${a.now}」不是 ISO 8601（YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss[Z|±HH:mm]）`); return 2; }
  let rules;
  try { ({ rules } = checkOnce({ root: a.root, logs: a.logs, now: a.now, rateLimit, watermark: a.watermark })); }
  catch (e) { if (e.code === 'WATERMARK_UNUSABLE') { console.error(`✗ ${e.message}`); return 2; } throw e; }
  return printRules(rules);
}

// 入口守卫：双向 realpath 归一后比较。realpath 相等（含经符号链接调 CLI）才执行 main() 并以 main 返回值退出；
// 作为库被 import（含动态路径 import()）时 argv[1] 指向调用方入口，只导出函数、不跑 main()，也绝不 process.exit 杀宿主。
const __rp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const __self = __rp(fileURLToPath(import.meta.url));
const __argv1 = process.argv[1] ? __rp(process.argv[1]) : '';
if (__argv1 === __self) { try { process.exit(main()); } catch (e) { if (e.code === 'USAGE') process.exit(2); throw e; } }

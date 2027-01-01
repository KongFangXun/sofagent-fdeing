// 语料 runner：把 corpus/*.json 展开到 os.tmpdir()，跑对应尺子，断言红门集合 == {expected_gate}。
// 用法：node tools/corpus-runner.mjs [--verbose]
// 退出码：0 全部命中 · 1 有未命中。CI 用；也供 --selftest 之外的第二道验证。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGates, GATES } from './lib/gates.mjs';
import { runRules, RULES } from './lib/rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'handbook', 'schema', 'tables.json'), 'utf8'));
const CORPUS = path.join(REPO, 'corpus');

/** 样本清单：期望样本数 = 本清单长度（不写死数字，加样本只改清单）。
 *  目录实数与清单不一致（删一例 / 改名 / 多出未登记例）即判败——删一例曾是 21/21 全绿 rc=0。
 *  另与判据正本联动：GATES 七门与 RULES 七条各须至少一例命中，避免清单与判据一起漂。 */
const EXPECTED_IDS = [
  'G1-dup-section', 'G1-header-renamed', 'G2-empty-cell', 'G2-zero-width', 'G3-orphan-state',
  'G4-dangling-target', 'G4-effect-grammar', 'G4-effect-obj-unknown', 'G4-target-unknown',
  'G5-empty-not-init', 'G5-object-without-action', 'G6-graph-bad-ref', 'G6-ref-out-of-domain',
  'G7-anchor-out-of-domain', 'G7-question-no-anchor',
  'R1-format-drift', 'R2-unregistered-state', 'R3-actor-system', 'R4-judge-no-basis',
  'R5-no-reject', 'R6-rate-near-limit', 'R7-object-cold',
];

/** 展开一例到临时目录。base = 'golden' 时从 toy/golden 复制，再用 patch 覆盖；logs 直接写。 */
function materialize(c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-corpus-'));
  if (c.base === 'golden') fs.cpSync(path.join(REPO, 'toy', 'golden'), dir, { recursive: true });
  for (const [name, content] of Object.entries(c.files ?? {})) fs.writeFileSync(path.join(dir, name), content);
  for (const name of c.remove ?? []) fs.rmSync(path.join(dir, name), { force: true });
  if (c.logs) { fs.mkdirSync(path.join(dir, 'logs')); for (const [name, content] of Object.entries(c.logs)) fs.writeFileSync(path.join(dir, 'logs', name), content); }
  return dir;
}

/** 一例：返回 { id, expected_gate, expected_rc, got_gates, ok, detail }。 */
export function runCase(c) {
  const dir = materialize(c);
  let got, rc;
  if (c.ruler === 'ontology') {
    const { gates } = runGates(dir, SCHEMA);
    got = gates.filter((g) => g.status === 'red').map((g) => g.gate);
    rc = got.length ? 1 : 0;
  } else {
    const rules = runRules({ root: dir, now: c.now, rateLimit: c.rate_limit ?? 10, schema: SCHEMA });
    const hard = rules.filter((r) => ['R1', 'R2', 'R3', 'R4'].includes(r.gate));
    got = hard.filter((r) => r.status === 'red').map((r) => r.gate);
    const soft = rules.filter((r) => ['R5', 'R6', 'R7'].includes(r.gate) && r.status !== 'green').map((r) => `${r.gate}:${r.status}`);
    rc = got.length ? 1 : 0;
    // 软项目标：期望该条达到 expected_status，且硬门无红
    if (['R5', 'R6', 'R7'].includes(c.expected_gate)) {
      const want = c.expected_status;
      const hit = soft.includes(`${c.expected_gate}:${want}`);
      return { id: c.id, expected_gate: c.expected_gate, expected_rc: c.expected_rc, got_gates: got, soft, ok: hit && !got.length && rc === c.expected_rc, detail: `soft=${JSON.stringify(soft)} want=${want}`, dir };
    }
  }
  const want = Array.isArray(c.expected_gate) ? c.expected_gate : [c.expected_gate]; // 允许多门（依赖条连带）：仍精确集合断言
  const ok = JSON.stringify([...got].sort()) === JSON.stringify([...want].sort()) && rc === c.expected_rc;
  return { id: c.id, expected_gate: c.expected_gate, expected_rc: c.expected_rc, got_gates: got, ok, detail: `got=${JSON.stringify(got)} rc=${rc}`, dir };
}

function main() {
  const verbose = process.argv.includes('--verbose');
  const files = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.json')).sort();
  let pass = 0; const fails = [];
  const seen = [];
  for (const f of files) {
    const c = JSON.parse(fs.readFileSync(path.join(CORPUS, f), 'utf8'));
    if (!c.expected_gate || c.expected_rc === undefined) { fails.push(`${f}: 缺 expected_gate / expected_rc`); continue; }
    seen.push(c.id);
    const r = runCase(c);
    if (r.ok) { pass++; if (verbose) console.log(`  ✓ ${c.id} · ${c.title}`); }
    else { fails.push(`${c.id}: ${r.detail}`); console.log(`  ✗ ${c.id} · ${c.title}\n      ${r.detail}`); }
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  // 样本数闸：期望数取自清单长度，不写死；删一例 / 多一例未登记 / 判据正本未覆盖即判败
  const missing = EXPECTED_IDS.filter((id) => !seen.includes(id));
  const extra = seen.filter((id) => !EXPECTED_IDS.includes(id));
  const want = [...GATES.map(([id]) => id), ...RULES.map(([id]) => id)];
  const covered = new Set(seen.flatMap((id) => { try { const g = JSON.parse(fs.readFileSync(path.join(CORPUS, `${id}.json`), 'utf8')).expected_gate; return Array.isArray(g) ? g : [g]; } catch { return []; } }));
  const uncovered = want.filter((g) => !covered.has(g));
  if (seen.length !== EXPECTED_IDS.length || missing.length || extra.length || uncovered.length) {
    const msg = `样本数不符：期望 ${EXPECTED_IDS.length} 例实得 ${seen.length} 例` +
      (missing.length ? `（缺 ${missing.join('、')}）` : '') + (extra.length ? `（多 ${extra.join('、')}）` : '') +
      (uncovered.length ? `（判据正本未覆盖：${uncovered.join('、')}）` : '');
    fails.push(msg); console.log(`  ✗ ${msg}`);
  }
  console.log(`corpus · ${pass}/${files.length} 命中 · ${fails.length} 败`);
  return fails.length ? 1 : 0;
}

// 入口守卫：双向 realpath 归一后比较。realpath 相等（含经符号链接调 CLI）才执行 main() 并以 main 返回值退出；
// 作为库被 import（含动态路径 import()）时 argv[1] 指向调用方入口，只导出函数、不跑 main()，也绝不 process.exit 杀宿主。
const __rp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const __self = __rp(fileURLToPath(import.meta.url));
const __argv1 = process.argv[1] ? __rp(process.argv[1]) : '';
if (__argv1 === __self) process.exit(main());

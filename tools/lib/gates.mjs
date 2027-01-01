// 定义期七门（判据正本即本文件 `GATES` 表）。只读本体，不写本体。
// 返回 { gates:[{gate:'G1', name, status:'green'|'red', fail:[{file,line,msg}]}], L, missing }

import fs from 'node:fs';
import path from 'node:path';
import { FOUR, locateTables, diffColumns, matchTarget, extractStateRefs, hasPronoun, parseRef, parseTables, readLines, col, dataRows } from './md-tables.mjs';

const GATES = [
  ['G1', '表头不动'], ['G2', '空值有记号'], ['G3', '状态有主'], ['G4', '写有归宿'],
  ['G5', '对象有动作'], ['G6', '图不改义'], ['G7', '问题有落点'],
];
const newGate = (id) => ({ gate: id, name: GATES.find((g) => g[0] === id)[1], status: 'green', fail: [] });
const red = (g, file, line, msg) => { g.status = 'red'; g.fail.push({ file, line, msg }); };

/** 缺件 → 直接依赖门各出一条 <件>:0。 */
function missingFileGates(T) {
  const deps = { objects: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'], actions: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'], verify: ['G1', 'G2', 'G7'], graph: ['G6'] };
  const missing = FOUR.filter((k) => !T[k].lines);
  const gates = Object.fromEntries(GATES.map(([id]) => [id, newGate(id)]));
  for (const k of missing) for (const gid of deps[k]) red(gates[gid], `${k}.md`, 0, '缺件');
  return { missing, gates };
}

/** init 标记校验：返回 null = 合法 init 骨架；否则返回「为什么不成立」的一句（供 G5 出声）。
 *  「文件存在」不算数——豁免标记在被校验目录内，内容不校验即等于把 G5 的开关交给 22 字节。 */
function initMarkerWhy(root) {
  const f = path.join(root, '.fdeing-init.json');
  if (!fs.existsSync(f)) return '且无 .fdeing-init.json（init 骨架才有此标记）';
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return '但 .fdeing-init.json 不是合法 JSON'; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return '但 .fdeing-init.json 不是 JSON 对象';
  if (typeof j.profile !== 'string' || !j.profile) return '但 .fdeing-init.json 缺 profile';
  // init 写出的是相对 root 的路径（绝对路径同样兼容）；相对路径按 root 解析
  const p = path.isAbsolute(j.profile) ? j.profile : path.resolve(root, j.profile);
  let st = null;
  try { st = fs.statSync(p); } catch { st = null; }
  if (!st || !st.isFile()) return `但 .fdeing-init.json 的 profile「${j.profile}」不存在或不是文件`;
  try {
    const rp = fs.realpathSync(p), rr = fs.realpathSync(root);
    if (rp === rr || rp.startsWith(rr + path.sep)) return `但 .fdeing-init.json 的 profile「${j.profile}」落在被量 root 内（自指豁免拒绝）`;
  } catch { return `但 .fdeing-init.json 的 profile「${j.profile}」路径不可解析`; }
  try { fs.accessSync(p, fs.constants.R_OK); } catch { return `但 .fdeing-init.json 的 profile「${j.profile}」不可读`; }
  if (typeof j.at !== 'string' || Number.isNaN(Date.parse(j.at))) return '但 .fdeing-init.json 的 at 不是合法时间戳';
  return null;
}

/** 跑七门。 */
export function runGates(root, schema) {
  const T = {};
  for (const k of FOUR) T[k] = { lines: readLines(path.join(root, `${k}.md`)) };
  const { missing, gates } = missingFileGates(T);

  const L = locateTables(root, schema);
  const C = L.get('objects.candidates'), S = L.get('objects.states'), ACT = L.get('actions.actions'), V = L.get('verify.questions');
  const B = L.get('bots.bots'), H = L.get('bots.handoffs'); // 第五件：缺件不判红（toy / golden / init 骨架无此件），有件才判
  const hasBots = (e) => !!e && e.issue !== 'missing-file';
  const bots = { gate: 'bots', name: '第五件承载', status: 'green', fail: [] }; // 独立条目：report.gates 第八项，缺件时恒绿

  // ── G1 表头不动（9 张；同节重复定义也红；缺件已记不重复；bots 缺件不红——非必备件）──
  for (const e of L.values()) {
    if (e.issue === 'missing-file') continue;
    if (e.issue === 'duplicate') {
      const cross = (e.duplicateSections ?? []).length >= 2;
      red(gates.G1, e.file, e.duplicateLines[0], `${cross ? '同标题出现在多个节' : '同节'}「${e.section}」命中 ${e.duplicateLines.length} 张表（重复定义）：行 ${e.duplicateLines.join(' / ')}`);
      continue;
    }
    if (e.found) continue;
    if (e.issue === 'header-mismatch') red(gates.G1, e.file, e.actualLine, `表头≠模板：${diffColumns(e.actual, e.expected)}`);
    else red(gates.G1, e.file, 0, `缺节「${e.section}」`);
  }

  // ── G2 空值有记号（只判已定位到的表；不判语义）──
  for (const e of L.values()) {
    if (!e.found) continue;
    for (const r of e.rows) for (let i = 0; i < e.columns.length; i++) {
      if (r.cells[i] === undefined || r.cells[i] === '') red(gates.G2, e.file, r.line, `空单元格 · 列「${e.columns[i]}」`);
    }
  }

  // 表头红则 G3/G4/G5/G6/G7 不出行级（表头红只出一条）；依赖表表头红 → 该门先出表头错
  // 依赖表不可读（表头≠模板 / 缺节 / 重复定义）→ 该门只出一条「依赖<表>…」，不判引用该表的行
  const readable = (e) => !!e && e.found && !e.issue; // 容错 undefined：指回/落点可指向 tables.json 之外的节
  // 指回 / 落点允许的域（G6 / G7 值域）：objects 四张 + actions 动作表。graph / verify 自身与散文节不是合法目标
  const REF_DOMAIN = new Set(['objects.md#对象候选表', 'objects.md#属性表', 'objects.md#状态表', 'objects.md#关系表', 'actions.md#动作表']);
  const refDomainOk = (ref) => REF_DOMAIN.has(`${ref.file}.md#${ref.section}`);
  /** 表不可按列读的原因句（纯重排自原三层三元，行为不变）。 */
  const whyOf = (e) => {
    if (e.issue === 'header-mismatch') return `表头≠模板，无法按列读：${diffColumns(e.actual, e.expected)}`;
    if (e.issue === 'duplicate') {
      const where = (e.duplicateSections ?? []).length >= 2 ? '同标题多节' : '同节';
      return `${where}重复定义（行 ${e.duplicateLines.join(' / ')}）`;
    }
    return `缺节「${e.section}」`;
  };
  const headerRed = (g, e, what) => {
    if (readable(e) || e.issue === 'missing-file') return; // 缺件已由 missingFileGates 记
    red(g, e.file, e.line, `${what}${whyOf(e)}`);
  };
  headerRed(gates.G3, S, '依赖状态表');
  headerRed(gates.G3, ACT, '依赖动作表');
  headerRed(gates.G4, ACT, '依赖动作表');
  headerRed(gates.G4, C, '依赖候选表');
  headerRed(gates.G4, S, '依赖状态表');
  headerRed(gates.G5, C, '依赖候选表');
  headerRed(gates.G5, ACT, '依赖动作表');
  headerRed(gates.G7, V, '依赖能力问题清单');
  /** G6/G7 专用：预扫本门所有 ref 目标，按 file#section 去重；目标表不可读（表头红/缺节/重复）各出一条「依赖<表>…」，
   *  返回 skip 集（`file#section`）；行级只跳引用该表的行，其它行照判。目标表缺件由 missingFileGates 的 <件>:0 承载。 */
  const dependencyFor = (g, refs, self) => {
    const skip = new Set();
    for (const ref of refs) {
      if (!ref) continue;
      const key = `${ref.file}#${ref.section}`;
      if (skip.has(key)) continue;
      const e = [...L.values()].find((x) => x.file === `${ref.file}.md` && x.section === ref.section);
      if (!e || readable(e) || e.issue === 'missing-file') continue; // 无此节 → 行级按「不在域」报；可读 / 缺件已记 → 跳过
      skip.add(key);
      red(g, e.file, e.line, `依赖${e.file.replace('.md', '')}「${e.section}」${whyOf(e)}`);
    }
    return skip;
  };

  const cands = C.found ? dataRows(C).map((r) => r.cells[col(C, '候选名称')]).filter(Boolean) : [];
  const candSet = new Set(cands);
  const stateKeys = new Set();
  if (S.found) {
    const iO = col(S, '对象'), iS = col(S, '状态');
    for (const r of dataRows(S)) stateKeys.add(`${r.cells[iO]}·${r.cells[iS]}`);
  }

  // G3 豁免词法：逐处检查「初始态 / 人工推进」前的否定前缀（非/不/并非/不是/不属于/禁止/无需，可夹空白或左括号）；
  // 只有至少一处豁免词未被否定才算豁免（堵「非 初始态」「非（初始态）」「禁止人工推进」等假绿）。
  const hasStateExemption = (text) => {
    for (const m of (text ?? '').matchAll(/初始态|人工推进/g)) {
      if (!/(?:非|不|并非|不是|不属于|禁止|无需)[\s（(]*$/.test((text ?? '').slice(0, m.index))) return true;
    }
    return false;
  };

  // ── G3 状态有主（产出 = 动作效果列里的「状态改X」；标记按「谁能改到这一状态」列括号计）──
  if (readable(S) && readable(ACT)) {
    const produced = new Set();
    const iE = col(ACT, '效果（改什么并写回哪）');
    for (const r of dataRows(ACT)) for (const s of extractStateRefs(r.cells[iE])) produced.add(s.state);
    const iO = col(S, '对象'), iS = col(S, '状态'), iW = col(S, '谁能改到这一状态');
    for (const r of dataRows(S)) {
      const st = r.cells[iS];
      if (!produced.has(st) && !hasStateExemption(r.cells[iW])) red(gates.G3, 'objects.md', r.line, `状态「${r.cells[iO]}·${st}」无产出动作且未标初始态/人工推进`);
    }
  }

  // ── G4 写有归宿（作用对象最长候选名前缀；效果列禁指代；效果状态 ∈ 状态表）──
  if (readable(C) && readable(ACT) && readable(S)) {
    const iT = col(ACT, '作用对象'), iE = col(ACT, '效果（改什么并写回哪）');
    for (const r of dataRows(ACT)) {
      const target = r.cells[iT] ?? '', effect = r.cells[iE] ?? '';
      const m = matchTarget(target, cands);
      if (!m) red(gates.G4, 'actions.md', r.line, `作用对象「${target}」不在对象候选表（按候选名最长前缀匹配）`);
      if (hasPronoun(effect)) red(gates.G4, 'actions.md', r.line, '效果列含指代词（同上/同前/同左），须写全目标');
      if (readable(S)) for (const s of extractStateRefs(effect)) {
        // 效果列对象名三种情况：① 显式且在候选表 → 用它；② 显式但不在候选表 → 红，不回落到作用对象；
        // ③ 未显式 → 沿用作用对象；作用对象匹配失败时归属不可定，不重复报（避免「null·X」）
        if (s.obj && !candSet.has(s.obj)) { red(gates.G4, 'actions.md', r.line, `效果列对象「${s.obj}」不在对象候选表`); continue; }
        const owner = s.obj ?? m;
        if (!owner) continue;
        if (!stateKeys.has(`${owner}·${s.state}`)) red(gates.G4, 'actions.md', r.line, `效果状态「${owner}·${s.state}」不在状态表`);
      }
    }
  }

  // ── bots 第五件（独立条目，不并入七门）：缺件不判（toy / golden / init 骨架无此件）。
  // 判据一：作用对象须在候选表有行；判据二：动作集合每个动作须在动作表有行；交接表引用的 bot_id 须在 bot 表有行。
  if (hasBots(B)) {
    headerRed(bots, B, '依赖 bot 表');
    headerRed(bots, H, '依赖交接表');
    // 依赖表（候选表 / 动作表）不可按列读：记 not-measured（黄，不拦），七门已各出一条表头红，此处不重复判红
    const notMeasured = (file, line, msg) => { if (bots.status === 'green') bots.status = 'yellow'; bots.fail.push({ file, line, msg }); };
    if (readable(B) && readable(C)) {
      const iT = col(B, '作用对象'), iId = col(B, 'bot_id');
      for (const r of dataRows(B)) {
        const t = r.cells[iT] ?? '';
        if (!candSet.has(t)) red(bots, 'bots.md', r.line, `bot「${r.cells[iId]}」作用对象「${t}」不在对象候选表`);
      }
    } else if (readable(B) && !readable(C)) notMeasured(C.file, C.line, '依赖候选表不可按列读，作用对象未判（not-measured）');
    if (readable(B) && readable(ACT)) {
      const iSet = col(B, '动作集合'), iId = col(B, 'bot_id'), iA = col(ACT, '动作');
      const actionSet = new Set(dataRows(ACT).map((r) => r.cells[iA]).filter(Boolean));
      for (const r of dataRows(B)) {
        for (const a of (r.cells[iSet] ?? '').split('·').map((s) => s.trim()).filter(Boolean)) {
          if (!actionSet.has(a)) red(bots, 'bots.md', r.line, `bot「${r.cells[iId]}」动作「${a}」不在动作表`);
        }
      }
    } else if (readable(B) && !readable(ACT)) notMeasured(ACT.file, ACT.line, '依赖动作表不可按列读，动作集合未判（not-measured）');
    if (readable(H) && readable(B)) {
      const idSet = new Set(dataRows(B).map((r) => r.cells[col(B, 'bot_id')]));
      const iId = col(H, 'bot_id'), iUp = col(H, '上游'), iDown = col(H, '下游');
      for (const r of dataRows(H)) {
        const id = r.cells[iId];
        if (!idSet.has(id)) red(bots, 'bots.md', r.line, `交接行「${id}」不在 bot 表`);
        for (const [i, dir] of [[iUp, '上游'], [iDown, '下游']]) {
          for (const x of (r.cells[i] ?? '').split('·').map((s) => s.trim()).filter((s) => s && s !== '无')) {
            if (!idSet.has(x)) red(bots, 'bots.md', r.line, `交接「${id}」${dir}「${x}」不在 bot 表`);
          }
        }
      }
    }
  }

  // ── G5 对象有动作（按作用对象列判；表头红已在上方出一条）──
  // 非 init 空表：无合法 root/.fdeing-init.json 且候选表无数据行（全占位或无行）→ 红。
  // init 骨架（标记合法）全占位合法——「空表只判结构」只对 init 成立；手填的本体空表不是骨架，是没填。
  // 标记不得「存在即豁免」：豁免文件就放在被校验目录内，22 字节的 `{"profile":"whatever"}` 曾关掉整条 G5。
  // 判据：profile 指向的画像文件必须真实存在且可读、at 必须是合法时间戳（`init` 写出的就是这两个字段，格式不变）。
  const initWhy = initMarkerWhy(root);
  if (initWhy !== null && readable(C) && dataRows(C).length === 0)
    red(gates.G5, 'objects.md', C.line, `空表非 init：候选表无数据行，${initWhy}`);
  if (readable(C) && readable(ACT) && dataRows(C).length) {
    const touched = new Set();
    const iT = col(ACT, '作用对象');
    for (const r of dataRows(ACT)) { const m = matchTarget(r.cells[iT] ?? '', cands); if (m) touched.add(m); }
    const iC = col(C, '候选名称');
    for (const r of dataRows(C)) if (!touched.has(r.cells[iC])) red(gates.G5, 'objects.md', r.line, `对象「${r.cells[iC]}」没有任何动作读或写`);
  }

  // ── G6 图不改义（类 ∈ 五类 + 指回可解；缺件已记）──
  if (T.graph.lines) {
    const gt = parseTables(T.graph.lines).filter((x) => JSON.stringify(x.columns) === JSON.stringify(['类', '内容', '指回']));
    // 正表节只认严格「元素行表」或「元素行表 ·」分隔后缀，不回退抓其它同表头节（防旧表/草稿诱饵绕过）；多张正表节逐表全审。
    const ts = gt.filter((x) => { const sec = x.section ?? ''; return sec === '元素行表' || sec.startsWith('元素行表 ·'); });
    if (!ts.length) red(gates.G6, 'graph.md', 0, '缺元素行表（表头须为 类|内容|指回）');
    else {
      const skip6 = dependencyFor(gates.G6, ts.flatMap((t) => dataRows(t).map((r) => parseRef(r.cells[2]))));
      for (const t of ts) for (const r of dataRows(t)) {
        const kind = r.cells[0], ref = parseRef(r.cells[2]);
        if (!['节点', '边', '状态', '规则', '动作'].includes(kind)) { red(gates.G6, 'graph.md', r.line, `类「${kind}」不在五类`); continue; }
        if (!ref) { red(gates.G6, 'graph.md', r.line, `指回「${r.cells[2]}」格式不合法`); continue; }
        if (skip6.has(`${ref.file}#${ref.section}`)) continue; // 依赖条已出，不逐行
        if (!refDomainOk(ref)) { red(gates.G6, 'graph.md', r.line, `指回不在域：${ref.file}#${ref.section}（只允许 objects 候选/属性/状态/关系 与 actions 动作表）`); continue; }
        const e = [...L.values()].find((x) => x.file === `${ref.file}.md` && x.section === ref.section);
        if (!readable(e)) continue; // 域内但不可读：依赖条已出
        // 行键正本见 templates/graph.md §4「元素行表」小节：节点/边/动作用第一列，状态为 <对象>·<状态>，规则为 <动作>·when（动作/属性行键取首列值）。
        // 规则类必须先指回动作表且行键带 ·when 后缀；非动作表域不剥 ·when 去撞首列，缺后缀也不盲目 slice。
        if (kind === '规则' && (ref.section !== '动作表' || !ref.key.endsWith('·when'))) {
          red(gates.G6, 'graph.md', r.line, `规则指回须为 动作表/<动作>·when，实得：${ref.file}#${ref.section}/${ref.key}`); continue;
        }
        const rows6 = dataRows(e);
        const firstCol = rows6.map((x) => x.cells[0]);
        const key = kind === '规则' ? ref.key.slice(0, -5) : ref.key;
        const keyOk = kind === '状态'
          ? rows6.some((x) => `${x.cells[0]}·${x.cells[1]}` === ref.key)
          : firstCol.includes(key);
        if (!keyOk) red(gates.G6, 'graph.md', r.line, `指回行键不存在：${ref.key}`);
      }
    }
  }

  // ── G7 问题有落点 ──
  if (readable(V)) {
    const iQ = col(V, '#'), iW = col(V, '谁问'), iA = col(V, '答得出吗'), iL = col(V, '落点');
    const skip7 = dependencyFor(gates.G7, dataRows(V).filter((r) => r.cells[iA] === '是').map((r) => parseRef(r.cells[iL] ?? '')));
    for (const r of dataRows(V)) {
      const q = r.cells[iQ], who = r.cells[iW] ?? '', ans = r.cells[iA] ?? '', land = r.cells[iL] ?? '';
      if (!who || who === '—') red(gates.G7, 'verify.md', r.line, `问题 ${q}「谁问」为空`);
      if (!['是', '否', '未测'].includes(ans)) red(gates.G7, 'verify.md', r.line, `问题 ${q}「答得出吗」=「${ans}」不在 {是,否,未测}`);
      if (ans !== '是') continue;
      const ref = parseRef(land);
      if (!ref) { red(gates.G7, 'verify.md', r.line, `问题 ${q} 答「是」但落点「${land}」格式不合法`); continue; }
      if (skip7.has(`${ref.file}#${ref.section}`)) continue; // 依赖条已出，不逐行
      if (!refDomainOk(ref)) { red(gates.G7, 'verify.md', r.line, `落点不在域：${ref.file}#${ref.section}（只允许 objects 四张与 actions#动作表）`); continue; }
      const e = [...L.values()].find((x) => x.file === `${ref.file}.md` && x.section === ref.section);
      if (!readable(e)) continue;
      // 落点行键与 graph §4 同一格式正本（见 verify.md §2「能力问题清单」的落点列说明）：候选/属性/关系/动作表取第一列，状态表取 <对象>·<状态>。
      const key = ref.key;
      const rows7 = dataRows(e);
      const ok = ref.section === '状态表'
        ? rows7.some((x) => `${x.cells[0]}·${x.cells[1]}` === key)
        : rows7.some((x) => x.cells[0] === key);
      if (!ok) red(gates.G7, 'verify.md', r.line, `落点行键不存在：${key}`);
    }
  }

  const order = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];
  return { gates: [...order.map((id) => gates[id]), bots], L, missing };
}

export { GATES };

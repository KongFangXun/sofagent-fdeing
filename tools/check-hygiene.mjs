#!/usr/bin/env node
// 文件卫生尺：代码注释里的数字行锚 · 正文档落超宽行。零依赖，只用 node。
// 用法：node tools/check-hygiene.mjs [--selftest] [--root <仓根>] [--width <码点数>]
//   缺省扫仓根下 git 跟踪件；非 git 目录退化为递归扫文件（跳过 .git / node_modules）。
//   rc=0 全绿；rc=1 有违规（逐条打印 文件:行 · 尺名 · 片段）。
// 两把尺（对应 AGENTS.md §3 硬线 8 展开与维护判据，不另立判据）：
//   A 注释行锚：tools/**/*.mjs · bench/*.py 的**注释**里写数字行锚 → 必腐：行号随上方增删漂移，
//     锚点扫描只扫 *.md 查不到它。改法：改符号锚（函数名 / 用法块名 / 章节号）。
//   B 超宽行：*.md 正文行 > width 码点（缺省 120）。豁免两类——表行（lstrip 后以 | 起头：拆行即破表）
//     与代码（``` 围栏内 · 缩进 ≥4 的缩进代码块：拆行即改语义）。码点按 Unicode 计（Python len 同口径）。
//
// 尺 A 覆盖面（如实声明，扩面须同批补 selftest 正例 + 单点变异）：
//   注释提取：mjs 行注释 · 块注释（跨行）· JSDoc（含 @see）；py 行注释 · docstring（三引号，跨行）。
//     字符串字面量（单双引号与反引号模板，含转义）整体跳过，故 URL 里的双斜杠不当注释；正则字面量按启发式跳过（见 extractComments）。
//   行锚形态（在注释文本内匹配，示例用〈N〉占位，不写实际行锚字面量——本文件自身也在扫描面）：
//     ① 中文「第〈N〉行」：阿拉伯 / 全角 / 中文数字（含大写数字、廿卅、零〇两）、千分位、
//        区间（连字符 / 短长横 / 波浪 / 「至」「到」连接两数）、分隔符为空格 / 制表 / 全角空格 / 无；
//     ② 无「第」的「行〈N〉」（排除「每行 / 该行 / 并行 / 多行 / 本行 / 上行 / 下行 / 换行」等散文前缀词）；
//     ③ 英文「line〈N〉」与复数区间形态（大小写不敏感）；
//     ④ GitHub 风格「井号 L〈N〉」；
//     ⑤ 文件行锚「某文件.扩展名〈N〉」（含全角冒号）；
//     ⑥ 裸「L〈N〉」（字母 L + 两位以上数字）。
//   已知不覆盖（不虚报零漏报）：字符串 / 模板字面量里的行锚（运行期值，非注释）；页码 / 节号等非行锚词；
//     单字母+1 位数字（与标识符无法区分）；.c .go .rs 等不在扫描面的扩展名；工具指令注释里的行号（会被抓——
//     按行锚处理，改法是删行号）；py 的 noqa 等伪注释不豁免。
//   可能过报（不虚报零误报）：②支已排除常见量词前缀，但其余「…行〈N〉」散文搭配仍可能误中，命中后人工核语义。
// selftest：正负样本各若干，内存内跑同一规则函数，不碰仓文件；期望条数钉在 version.mjs 的 SELFTEST_KEYS。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SELFTEST_KEYS } from './lib/version.mjs';

const WIDTH_DEFAULT = 120;
const ANCHOR_GLOBS = [/^tools\/.*\.mjs$/, /^bench\/.*\.py$/];

// 数字：阿拉伯 · 全角 · 中文（含大写与 廿卅）
const NUM = '[0-9０-９一二三四五六七八九十零〇两壹贰叁肆伍陆柒捌玖拾佰仟廿卅]';
const SEP = '[\\s\\u3000]*';                     // 空格 / 制表 / 全角空格
const RANGE = `(?:${SEP}[-–—~～至到]${SEP}${NUM}+)?`;
const CN_DIGIT = '[零〇一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾佰仟廿卅]+';
export const ANCHOR_RE = new RegExp([
  // ① 第〈N〉行（千分位 · 区间 · 任意分隔）
  `第${SEP}[0-9０-９]+(?:[,\uFF0C，][0-9０-９]+)*${RANGE}${SEP}行`,
  `第${SEP}${CN_DIGIT}${RANGE}${SEP}行`,
  // ② 行〈N〉（前面不是「第」，避免与 ① 双计；前面不是字母数字与常见散文前缀词，避免「每行 80 字」类误报）
  `(?<![第\\w每该并多本上下换])行${SEP}[0-9０-９]+(?:${SEP}[-–—~～至到]${SEP}[0-9０-９]+)?`,
  // ③ line〈N〉及其复数区间（大小写不敏感，见 flags）
  `\\blines?${SEP}\\d+${SEP}(?:[-–]${SEP}\\d+)?`,
  // ④ GitHub 风格 井号L〈N〉
  `#L\\d+`,
  // ⑤ 文件行锚 某文件.扩展名〈N〉（含全角冒号）
  `\\b[A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:mjs|cjs|js|jsx|ts|tsx|py|md|json|ya?ml|sh|sql|css|html)(?::|：)\\d+\\b`,
  // ⑥ 裸 L〈N〉
  `\\bL\\d{2,}\\b`,
].join('|'), 'i');

export const HYGIENE_RULES = [
  ['A', '注释行锚', '代码注释不得写数字行锚（第 N 行 · 行 42 · line N · #LN · file.ext:N · LN），改符号锚'],
  ['B', '超宽行', '正文行 > width 码点（表行与代码豁免）'],
];

function listFiles(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (out.trim()) return out.split('\n').filter(Boolean);
  } catch { /* 非 git */ }
  const acc = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else acc.push(r);
    }
  };
  walk('');
  return acc.sort();
}

// ---- 注释提取（尺 A 第一步）----
// 返回 [{ line, text }]：每个注释片段一条，text 含片段全文（块注释跨行合并为一段，行号取起始行）。
// 字符串 / 模板字面量 / 正则字面量整体跳过：URL 里的双斜杠不当注释，正则里的行锚模式不当行锚。
export function extractComments(rel, text) {
  const isPy = rel.endsWith('.py');
  const out = [];
  const push = (line, s) => { if (s) out.push({ line, text: s }); };
  let i = 0; let line = 1;
  const n = text.length;
  // mjs：上一个有效（非空白）字符，用于判断 / 是除号还是正则起点
  let lastSig = '';
  const regexPrecursors = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '\n', '']);
  const kwBefore = () => /(?:^|[^\w$.])(?:return|typeof|case|in|of|new|delete|void|do|else)\s*$/;
  while (i < n) {
    const c = text[i];
    if (c === '\n') { line++; i++; if (!isPy) lastSig = '\n'; continue; }
    if (!isPy && /\s/.test(c)) { i++; continue; }
    if (isPy && c === '#') {                     // py 行注释
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      push(line, text.slice(i, j)); i = j; continue;
    }
    if (isPy && (text.startsWith('"""', i) || text.startsWith("'''", i))) {   // py docstring
      const q = text.slice(i, i + 3); const start = line; let j = i + 3;
      while (j < n && !text.startsWith(q, j)) { if (text[j] === '\n') line++; j++; }
      push(start, text.slice(i, Math.min(n, j + 3))); i = j + 3; continue;
    }
    if (isPy && (c === '"' || c === "'")) {      // py 普通字符串
      const q = c; const start = i; i++;
      while (i < n && text[i] !== q) { if (text[i] === '\\') i++; else if (text[i] === '\n') break; i++; }
      i++; lastSig = q; continue;
    }
    if (!isPy && (text.startsWith('//', i))) {   // mjs 行注释
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      push(line, text.slice(i, j)); i = j; continue;
    }
    if (!isPy && text.startsWith('/*', i)) {     // mjs 块注释 / JSDoc（跨行）
      const start = line; let j = text.indexOf('*/', i + 2); if (j < 0) j = n; else j += 2;
      push(start, text.slice(i, j));
      line += (text.slice(i, j).match(/\n/g) || []).length; i = j; lastSig = ''; continue;
    }
    if (!isPy && (c === '"' || c === "'" || c === '`')) {   // mjs 字符串 / 模板
      const q = c; i++;
      while (i < n && text[i] !== q) { if (text[i] === '\\') i++; else if (text[i] === '\n' && q !== '`') break; else if (text[i] === '\n') line++; i++; }
      i++; lastSig = q; continue;
    }
    if (!isPy && c === '/') {                    // 正则字面量 启发式
      const prevLineStart = text.lastIndexOf('\n', i - 1) + 1;
      const before = text.slice(prevLineStart, i);
      if (lastSig === '' || regexPrecursors.has(lastSig) || kwBefore().test(before)) {
        let j = i + 1; let inClass = false;
        while (j < n && text[j] !== '\n') {
          if (text[j] === '\\') { j += 2; continue; }
          if (text[j] === '[') inClass = true; else if (text[j] === ']') inClass = false;
          else if (text[j] === '/' && !inClass) break;
          j++;
        }
        if (j < n && text[j] === '/') { i = j + 1; while (i < n && /[a-z]/i.test(text[i] || '')) i++; lastSig = '/'; continue; }
      }
      i++; lastSig = '/'; continue;
    }
    if (!isPy) lastSig = c;
    i++;
  }
  return out;
}

// ---- 尺 A：注释行锚 ----
// 对每个注释片段按行匹配；同一注释行只报一次（多个形态并存不重复计）。
export function commentAnchorHits(rel, text) {
  if (!ANCHOR_GLOBS.some((g) => g.test(rel))) return [];
  const hits = [];
  for (const cm of extractComments(rel, text)) {
    const lines = cm.text.split('\n');
    lines.forEach((ln, k) => {
      const m = ANCHOR_RE.exec(ln);
      if (m) hits.push({ rule: 'A', rel, line: cm.line + k, snippet: m[0].replace(/\s+/g, ' '), text: ln.trim().slice(0, 100) });
    });
  }
  return hits;
}

// ---- 尺 B：超宽行 ----
export function wideLineHits(rel, text, width = WIDTH_DEFAULT) {
  if (!rel.endsWith('.md')) return [];
  const hits = [];
  let inFence = false;
  text.split('\n').forEach((ln, i) => {
    const s = ln.trimStart();
    const indent = ln.length - s.length;
    if (/^(```|~~~)/.test(s)) {
      // 围栏开 / 闭均须缩进 ≤3（CommonMark）：缩进 ≥4 的围栏行是缩进代码块内容，不是围栏；
      // 闭合不要求与开围栏同缩进（n-1：此前要求相等，缩进更深的闭合行会让其后正文被当代码吞掉）。
      if (indent <= 3) {
        inFence = !inFence;
      }
      return;
    }
    if (inFence || indent >= 4) return;           // 代码围栏 / 缩进代码块
    if (s.startsWith('|')) return;                 // 表行
    const cps = Array.from(ln).length;             // 码点，非 utf-16 单元
    if (cps > width) hits.push({ rule: 'B', rel, line: i + 1, snippet: `${cps} 码点`, text: s.slice(0, 40) + '…' });
  });
  return hits;
}

export function scanFiles(root, files, width = WIDTH_DEFAULT) {
  const hits = [];
  for (const rel of files) {
    let text;
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    hits.push(...commentAnchorHits(rel, text), ...wideLineHits(rel, text, width));
  }
  return hits;
}

export function runScan(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), width = WIDTH_DEFAULT) {
  const hits = scanFiles(root, listFiles(root), width);
  for (const h of hits) console.log(`${h.rel}:${h.line} · 尺${h.rule} ${h.snippet} · ${h.text}`);
  console.log(`hygiene · ${hits.length} 条违规 · 尺 A 注释行锚 / 尺 B 超宽行(>${width} 码点，表行与代码豁免)`);
  return hits.length === 0 ? 0 : 1;
}

export function runSelftest() {
  const ran = []; const bad = [];
  const ok = (name, cond, detail) => { if (cond) ran.push(name); else bad.push(`${name}：${detail}`); };
  // 样本里的行锚字面量用拼接构造：本文件自身也在尺 A 的扫描面（tools/*.mjs），写死即自命中。
  // 注意本文件的 ANCHOR_RE 定义本身以字符串拼出、不含完整行锚字面量；注释里只写形态描述。
  const D = (n) => `第 ${n} 行`;         // 第 N 行
  const LQ = (n) => `line ${n}`;         // line N
  const HL = (n) => `#${'L'}${n}`;       // #LN
  const FA = (f, n) => `${f}:${n}`;      // file.ext:N
  const LB = (n) => `${'L'}${n}`;        // LN
  const XW = (n) => `行 ${n}`;           // 行 N
  const anchorCase = (name, rel, text, expect) => ok(name, commentAnchorHits(rel, text).length === expect, `${rel} ${JSON.stringify(text)} 命中=${JSON.stringify(commentAnchorHits(rel, text).map((h) => [h.line, h.snippet]))} 期望=${expect}`);
  // ---- 尺 A 正例：注释种类 ----
  anchorCase('A-mjs-line-comment', 'tools/x.mjs', '// 见 ' + D(36), 1);
  anchorCase('A-mjs-block-multiline', 'tools/x.mjs', '/* 头\n * 见 ' + D('四十二') + '\n */', 1);
  anchorCase('A-mjs-block-inline', 'tools/x.mjs', 'const a = 1; /* ' + D(5) + ' */', 1);
  anchorCase('A-jsdoc-see', 'tools/x.mjs', '/**\n * @see ' + D(12) + ' 的用法\n */\nfunction f() {}', 1);
  anchorCase('A-py-hash', 'bench/eval.py', '    # 同 ' + D(7), 1);
  anchorCase('A-py-docstring', 'bench/eval.py', 'def f():\n    """说明\n\n    见 ' + D(9) + '\n    """\n    pass', 1);
  anchorCase('A-py-docstring-single', 'bench/eval.py', "'''" + XW(3) + "'''", 1);
  anchorCase('A-two-comments-two-hits', 'tools/x.mjs', '// ' + D(1) + '\ncode;\n// ' + D(2), 2);
  // ---- 尺 A 正例：形态 ① 第 N 行 变体 ----
  // 每条正例只被「自己的」分支抓到（单点变异时该条必红，不被邻支代抓）——
  // #L 样本用一位数字（否则⑥裸 L 也抓）；全角样本仅①阿拉伯支可抓（CN_DIGIT 不含全角）。
  anchorCase('A-cn-fullwidth-digit', 'tools/x.mjs', '// ' + D('４２'), 1);
  anchorCase('A-cn-tab-sep', 'tools/x.mjs', '// 第\t42\t行', 1);
  anchorCase('A-cn-ideographic-space', 'tools/x.mjs', '// 第\u300042\u3000行', 1);
  anchorCase('A-cn-uppercase-numeral', 'tools/x.mjs', '// ' + D('壹拾柒'), 1);
  anchorCase('A-cn-twenty', 'tools/x.mjs', '// ' + D('廿'), 1);
  anchorCase('A-cn-thousands', 'tools/x.mjs', '// ' + D('1,024'), 1);
  anchorCase('A-cn-range', 'tools/x.mjs', '// 第3-5行', 1);
  anchorCase('A-cn-range-to', 'tools/x.mjs', '// ' + D(3) + ' 至 5 行', 1);
  // ---- 尺 A 正例：形态 ②–⑥ ----
  anchorCase('A-xing-no-di', 'tools/x.mjs', '// ' + XW(42), 1);
  anchorCase('A-en-line', 'tools/x.mjs', '// see ' + LQ(42), 1);
  anchorCase('A-en-line-capital', 'tools/x.mjs', '// see ' + `Line 42`, 1);
  anchorCase('A-en-lines-range', 'tools/x.mjs', '// see ' + `lines 42-50`, 1);
  anchorCase('A-gh-hashL', 'tools/x.mjs', '// 见 README ' + HL(7), 1);
  anchorCase('A-file-anchor-mjs', 'tools/x.mjs', '// 见 ' + FA('fdeing.mjs', 42), 1);
  anchorCase('A-file-anchor-py', 'bench/eval.py', '# 见 ' + FA('eval.py', 287), 1);
  anchorCase('A-file-anchor-fullwidth-colon', 'tools/x.mjs', '// ' + FA('README.md', '12').replace(':', '：'), 1);
  anchorCase('A-L-bare', 'tools/x.mjs', '// ' + LB(42), 1);
  // ---- 尺 A 负例（防误报）----
  anchorCase('N-url-in-string', 'tools/x.mjs', 'const u = "https://example.com/a#L42";', 0);
  anchorCase('N-url-in-string-line', 'tools/x.mjs', "const u = 'https://example.com/x'; // ok", 0);
  anchorCase('N-anchor-in-string-literal', 'tools/x.mjs', `const s = '${D(3)}'; const t = \`${LQ(5)}\`;`, 0);
  anchorCase('N-anchor-in-regex-literal', 'tools/x.mjs', 'const r = /' + HL(421) + '/; const s = x.replace(/line \\d+/, "");', 0);
  // 正则里的 \/\/ 若被当行注释起点，其后的真注释与代码都会被误切；本例证正则字面量整体跳过。
  anchorCase('N-regex-with-double-slash', 'tools/x.mjs', 'const re = /https?:\\/\\//; // tail ok', 0);
  anchorCase('N-code-with-number', 'tools/x.mjs', 'const n = 42; // 42 items', 0);
  anchorCase('N-time-like-colon', 'tools/x.mjs', '// 10:30 出发，rc=1，utf8', 0);
  anchorCase('N-non-code-scope', 'docs/a.md', '// ' + D(3), 0);
  anchorCase('N-md-out-of-scope', 'skill/handoff/SKILL.md', '// ' + HL(9), 0);
  anchorCase('N-L-one-digit', 'tools/x.mjs', '// 见 L5 与 L7 档位', 0);
  anchorCase('N-page-42', 'tools/x.mjs', '// page 42 / §42 / v2', 0);
  anchorCase('N-py-string-with-hash', 'bench/eval.py', 's = "a#L42"; t = \'x\' + "#L7"', 0);
  anchorCase('N-table-row-in-md', 'README.md', '| a | b |\n|---|---|\n| ' + D(3) + ' | x |', 0);
  anchorCase('N-division-not-regex', 'tools/x.mjs', 'const q = a / b / c; // 除法', 0);
  // ②支散文前缀负例：「每行 / 该行 / 并行 / 多行 / 本行」+ 数字不是行锚（上下换同理，合一条覆盖）
  anchorCase('N-xing-per-line', 'tools/x.mjs', '// 每行 80 字', 0);
  anchorCase('N-xing-that-line', 'tools/x.mjs', '// 该行 3 处错误', 0);
  anchorCase('N-xing-parallel', 'tools/x.mjs', '// 并行 4 条', 0);
  anchorCase('N-xing-multi-line', 'tools/x.mjs', '// 多行 2 段', 0);
  anchorCase('N-xing-this-line', 'tools/x.mjs', '// 本行 5 个字', 0);
  anchorCase('N-xing-up-down-newline', 'tools/x.mjs', '// 上行 12 字 · 下行 9 字 · 换行 2 次', 0);
  anchorCase('A-self-source-clean', 'tools/check-hygiene.mjs', fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'), 0);
  const wide = (name, rel, text, expect, width = 30) => ok(name, wideLineHits(rel, text, width).length === expect, `${rel} 命中=${wideLineHits(rel, text, width).length} 期望=${expect}`);
  wide('B-plain-over', 'a.md', 'x'.repeat(31), 1);
  wide('B-plain-at-limit', 'a.md', 'x'.repeat(30), 0);
  wide('B-table-exempt', 'a.md', '| ' + 'x'.repeat(40) + ' |', 0);
  wide('B-fence-exempt', 'a.md', '```\n' + 'x'.repeat(40) + '\n```', 0);
  wide('B-indent-code-exempt', 'a.md', '    ' + 'x'.repeat(40), 0);
  wide('B-after-fence-checked', 'a.md', '```\ncode\n```\n' + 'y'.repeat(31), 1);
  wide('B-codepoint-not-utf16', 'a.md', 'é'.repeat(31), 1);
  wide('B-cjk-mixed', 'a.md', '中'.repeat(16) + 'ab'.repeat(8), 1);
  wide('B-non-md-skip', 'a.json', 'x'.repeat(31), 0);
  wide('B-closed-fence-not-sticky', 'a.md', '```\n```\n' + 'z'.repeat(31), 1);
  // n-1：闭合围栏缩进 ≠ 开围栏缩进（均 ≤3）也是闭合；此前要求相等，其后正文被当代码吞掉。
  wide('B-fence-close-shallower-indent', 'a.md', '  ```\n' + 'x'.repeat(40) + '\n```\n' + 'z'.repeat(31), 1);
  // 缩进 ≥4 的围栏行是围栏内容不是闭合；其后真闭合，正文仍受检。
  wide('B-fence-close-deeper-is-content', 'a.md', '```\n' + 'x'.repeat(40) + '\n    ```\n' + 'y'.repeat(40) + '\n```\n' + 'z'.repeat(31), 1);
  wide('B-fence-open-deeper-is-code', 'a.md', '    ```\n' + 'q'.repeat(31) + '\n', 1);
  // 键集合核：与 version.mjs 的 SELFTEST_KEYS.hygiene 逐项相等（缺 / 多 / 重复都红），不写死条数。
  const EXPECTED = SELFTEST_KEYS.hygiene;
  const missing = EXPECTED.filter((k) => !ran.includes(k));
  const extra = ran.filter((k) => !EXPECTED.includes(k));
  const dup = ran.filter((k, i) => ran.indexOf(k) !== i);
  if (missing.length || extra.length || dup.length) bad.push(`断言键集合不符：缺 [${missing}] 多 [${extra}] 重复 [${dup}]`);
  if (bad.length) console.log(bad.join('\n'));
  else console.log('selftest check-hygiene · 尺 A 注释行锚 / 尺 B 超宽行 正负样本全过');
  console.log(`selftest check-hygiene · ${ran.length - dup.length} 过 / ${bad.length} 败`);
  return bad.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a.includes('--selftest')) process.exit(runSelftest());
  if (a.includes('--help') || a.includes('-h')) { console.log('用法：node tools/check-hygiene.mjs [--selftest] [--root <仓根>] [--width <码点数>]'); process.exit(0); }
  let root = process.cwd();
  let width = WIDTH_DEFAULT;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--root' && a[i + 1]) root = path.resolve(a[++i]);
    else if (a[i] === '--width' && a[i + 1]) { width = Number(a[++i]); if (!Number.isInteger(width) || width < 1) { console.error('--width 须为正整数'); process.exit(2); } }
    else { console.error(`未知参数 ${a[i]}`); process.exit(2); }
  }
  process.exit(runScan(root, width));
}

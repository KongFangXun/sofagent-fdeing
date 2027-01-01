// fdeing 版本号唯一来源。所有 --version 与报告 gates 版本都从这里取，不写第二遍。
export const VERSION = '1.0.0';

/**
 * 三件 `--selftest` 的断言键清单（**外部锚点**：清单与断言分居两个文件）。
 * 判据：期望通过数 = 本清单长度，不写死数字；实跑的键集合必须与本清单**完全相等**（缺一个 / 多一个都红）。
 * 清单放在这里而不是各 selftest 自己文件里，是因为「清单项 + 断言」同文件一起删时，闸不响——
 * 清单与断言同文件即可同步削平（曾实测 events 削 X3 → 13 过 / 0 败 rc=0，cli 削 version → 36 过 / 0 败 rc=0）。
 * 分居两文件后：只删断言 → 缺键；只删清单 → 多键；插入假断言 → 多键；均 rc≠0 并点名。
 * 加断言须同时改本清单（加样本只改一处清单 + 一处断言，不再有第三处数字）。
 *
 * 与 `tools/corpus-runner.mjs` 的 `EXPECTED_IDS` 是**两个各自独立的清单**，语义不同、互不派生：
 * 本清单 = 三件 selftest 的**断言键**（加/删一条断言改这里）；`EXPECTED_IDS` = `corpus/` 的**语料样本 id**（加/删一个样本改那里）。
 * 加一条新断言不会动语料、加一个语料样本不会动断言，故不构成「同一个数字写两遍」的漏改风险；
 * 两处都只由「清单长度」推出期望数，不写死数字（历史教训：早期 ratchet 脚本写死期望数，加语料时漏改即假报）。
 */
export const SELFTEST_KEYS = {
  /** check-ontology --selftest：39 条 */
  ontology: [
    'golden-green', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'F3', 'F4', 'N1', 'N2', 'N4',
    '①dupsec', '①toy', '②zw', '②sp', '③forms', '③幽灵态-1', '③幽灵态-2', '③幽灵态-3',
    '④zw', '④un', '⑤', '⑤init', 'g6h', 'g6i', 'g6j', 'g7c', 'g7d', 'g7a',
    'R-1', 'regress', 'cover', 'bots-ok', 'bots-target-unknown', 'bots-action-unknown', 'bots-handoff-dangling', 'bots-missing',
  ],
  /** check-events --selftest：14 条（green + RULES 七条 + 空日志 + 增量 / 水位 / W2 / W1 / X3） */
  events: ['green', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'empty', 'incr', 'wm', 'W2', 'W1', 'X3'],
  /** fdeing --selftest：42 条（D3a 三模式各一条 · export ⑤a/⑤b/⑤c 各一条，均按运行期实际键计） */
  cli: [
    'init', 'check-rc0', 'out-symlink', 'ancestor-symlink', 'export-symlink', 'watch-file-symlink', 'state-reports-symlink', 'check-banner', 'next', 'watch-once', 'watch-no-state', 'verify', '裁定1', 'M3', 'W5',
    'D3a-check', 'D3a-next', 'D3a-watch', 'D3a-direct', 'D3a-tmp', 'D3a-fdeing',
    'rc1', 'rc2-root', 'rc2-flag', 'rc2-mode',
    'verify-tamper', 'verify-no-root', 'verify-at-nonce', 'verify-target-null', 'N3-unreadable', 'N3-badjson',
    'export1', 'export2', 'export3', 'export4', 'export5', 'export5a', 'export5b', 'export5c',
    'export6-direct', 'export6-cli', 'version',
  ],
  /** check-hygiene --selftest 断言键（断言在 tools/check-hygiene.mjs；期望通过数 = SELFTEST_KEYS.hygiene 键数，不写死计数） */
  hygiene: [
    'A-mjs-line-comment', 'A-mjs-block-multiline', 'A-mjs-block-inline', 'A-jsdoc-see', 'A-py-hash', 'A-py-docstring', 'A-py-docstring-single', 'A-two-comments-two-hits',
    'A-cn-fullwidth-digit', 'A-cn-tab-sep', 'A-cn-ideographic-space', 'A-cn-uppercase-numeral', 'A-cn-twenty', 'A-cn-thousands', 'A-cn-range', 'A-cn-range-to',
    'A-xing-no-di', 'A-en-line', 'A-en-line-capital', 'A-en-lines-range', 'A-gh-hashL', 'A-file-anchor-mjs', 'A-file-anchor-py', 'A-file-anchor-fullwidth-colon', 'A-L-bare',
    'N-url-in-string', 'N-url-in-string-line', 'N-anchor-in-string-literal', 'N-anchor-in-regex-literal', 'N-code-with-number', 'N-time-like-colon', 'N-non-code-scope', 'N-md-out-of-scope',
    'N-L-one-digit', 'N-page-42', 'N-py-string-with-hash', 'N-table-row-in-md', 'N-division-not-regex', 'N-regex-with-double-slash', 'A-self-source-clean',
    'N-xing-per-line', 'N-xing-that-line', 'N-xing-parallel', 'N-xing-multi-line', 'N-xing-this-line', 'N-xing-up-down-newline',
    'B-plain-over', 'B-plain-at-limit', 'B-table-exempt', 'B-fence-exempt', 'B-indent-code-exempt', 'B-after-fence-checked', 'B-codepoint-not-utf16', 'B-cjk-mixed', 'B-non-md-skip', 'B-closed-fence-not-sticky',
    'B-fence-close-shallower-indent', 'B-fence-close-deeper-is-content', 'B-fence-open-deeper-is-code',
  ],
};

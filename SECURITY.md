# 安全策略

核心 CLI（`tools/`）不收集数据、不联网、不执行外部命令；`plugin/` 插件经子进程执行本仓 `node tools/fdeing.mjs`，其调用面同属安全审查。主要问题两类：判据被绕过，或工具说谎。

## 1. 支持范围

`v1.0.0`（首版）。

## 2. 报什么

| 类型 | 例 | 为什么算 |
|---|---|---|
| 判据被绕过 | 改表头 / 空值 / 悬空状态后 `check` 仍 rc=0 | 七门有漏判，下游按错位读 |
| 复算说谎 | 改 `report.json` 后 `verify` 仍 rc=0 | 报告可信度归零 |
| 运行态写进仓 | `watch` 把 `.fdeing/` 写进 `--root` | 脏提交面 |

`verify` 只做复算一致（v1.0 无签名）——已登记档位，不是漏洞。

## 3. 不报什么

- 「结构通过但本体语义错」：工具判不了语义，报告首行已印「结构通过 ≠ 语义通过」。
- 改 `report.json` 充数且改了输入：档位「依赖调用方」，CI 独立跑拦。
  `bench/` 题面争议不是安全反馈，走 `CONTRIBUTING.md` §1 的 `repo` 类（括注含 `bench/` 题面，标题 `repo/bench-<题号>`）。

## 4. 怎么报

不公开开 issue。写明命令 · 期望 rc · 实得 rc · 最小复现样本（放 `/tmp`，不放仓内），标题 `sec/<件名>`（`tools/fdeing.mjs` · `tools/lib/*.mjs` …）。
渠道：安全反馈是 `CONTRIBUTING.md` §1 四类中的第四类；托管后走 GitHub 私密漏洞报告（入口 Settings → Security → Advisories，启用前不接收），
托管前不发队列、不设邮箱——与 `CONTRIBUTING.md` §2「本地差异」同口径。家族门面仓 sofagent 的 `SECURITY.md` 只覆盖其 `apps/`，本仓不借用它的渠道。

## 5. 响应

确认 3 个工作日 · 修复评估 10 个工作日（与 `CONTRIBUTING.md` §2 四类时限同口径）；修复随下一版，判级不低于 `Y`。

---
name: cordis-plugin-sofagent-fdeing
description: fdeing 工具集转发插件说明——入口模式、最小判据、构建方式与故障行为的简短指针。
---

# cordis-plugin-sofagent-fdeing

fdeing 工具集转发插件（seam: non-seam:tool-set）——桥接仓内 `tools/fdeing.mjs`。

## 1. 步骤与判据

- 入口模式：`init` · `check` · `next` · `watch` · `verify` · `export`。
- 最小判据：只转发清单内模式；下游失败返回错误信封，不假绿；超时 10s。
- 反例：不补业务规则，不把超时或不可达记为成功。
- 单次巡检：`watch` 做单次巡检须传 `--once`；不传 `--once` 会常驻轮询并在 10s 超时返回 `ok:false`（`DOWNSTREAM_UNAVAILABLE`）。
- 分发边界：本插件随仓源码树桥接 `tools/fdeing.mjs`，不承诺独立 npm 安装包分发（包内不含仓根 `tools/`）。

## 2. 构建

离线零依赖：`npm run build` 产出 `dist/index.js`（仓外件 / 人工判读：本地未入库构建产物）。
下游不可达或超时时返回 `ok:false` 错误信封（`DOWNSTREAM_UNAVAILABLE` / `DOWNSTREAM_ERROR`）并记「未审」日志；宿主是否继续放行由宿主决定（本仓未测）。

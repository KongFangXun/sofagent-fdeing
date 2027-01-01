---
name: cordis-plugin-sofagent-fdeing
slug: cordis-plugin-sofagent-fdeing
version: 1.0.0
displayName: fdeing 工具集插件
description: fdeing 工具集转发插件：需要对仓内 fdeing 本体画像、结构检查、下一步建议、巡检、复核或导出时加载。只转发 CLI，不代判本体对错。
summary: 转发 fdeing CLI 六模式的 cordis 插件。
tags:
  - sofagent
  - cordis
  - plugin
  - fde
license: LicenseRef-MITNC-1.1
homepage: https://github.com/KongFangXun/sofagent-fdeing
---

# cordis-plugin-sofagent-fdeing

fdeing 工具集转发（seam: non-seam:tool-set）：把宿主侧调用转到仓内 `tools/fdeing.mjs` 的六种模式，不做本体对错判定。

## 1. 何时用

- 需要初始化本体画像骨架、跑结构检查、取下一步建议、起巡检、复核报告或导出本体时使用。
- 边界：只转发命令与输出；本体是否通过由仓内 fdeing 工具判据决定，本插件不解释、不改写结论。

## 2. 步骤

1. 选定模式：`init` / `check` / `next` / `watch` / `verify` / `export`。
2. 经插件入口调用对应模式，参数按仓内 `tools/fdeing.mjs` 各模式旗标透传；`watch` 做单次巡检须显式带 `--once`（不带则常驻轮询，10s 超时返回错误信封）。
3. 取回信封：`ok` 为成功；`code` 为退出分类；`result` 为下游标准输出；`reason` 为失败时的错误信息。

## 3. 最小判据

- 模式名必须在六种模式清单内；清单外命令不进插件面。
- 下游返回非零退出码时，信封 `ok=false` 并保留错误输出，不假绿。
- 下游不可达、超时或异常时，返回不可达错误信封并在日志标注「未审」。

## 4. 反例

- 不在插件内补充业务规则、改写下游结论或替本体下通过/不通过判断。
- 不把下游超时或不可达记为成功；不调用清单外的仓内命令。

## 5. 故障行为

下游不可达、超时或进程异常时：插件返回 `ok:false` 错误信封（`DOWNSTREAM_UNAVAILABLE` / `DOWNSTREAM_ERROR`）并记录可见日志「未审」；
不崩进程、不伪造成功结果。插件不替宿主做放行或拦截，宿主侧动作由宿主决定（本仓未测宿主行为）。

## 6. 下一步读哪里

- 仓内 `tools/fdeing.mjs` 各模式旗标与判据；`handbook/` 本体画像流程。

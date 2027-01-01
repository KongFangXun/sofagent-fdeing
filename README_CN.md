<p align="center">
  <img src="./sofagent.png" alt="sofagent-fdeing logo" width="120" />
</p>

# sofagent-fdeing

AI 时代的前置部署方法论：哪些活交给 Agent、哪些必须人拍板、怎么证明它做对了。[English](README.md)

## 1. 定位

FDEing 方法论本身，加上把它变成读数的工具；读者是要把一段业务交给 AI 重构的人与 Agent。不含模型、不含客户材料。
手册正文在 [`handbook/`](handbook/00-start.md)，全部中文。

## 2. 怎么跑

在仓根跟跑 toy 示例（约 15 分钟）。第 1 步按设计退出 1（`gates_fail`），第 2–4 步退出 0。每次用新建临时目录，重跑不撞上次目录：

```sh
FD_QS=$(mktemp -d)
node tools/fdeing.mjs check --root toy --state-dir "$FD_QS/state"
node tools/fdeing.mjs init --profile templates/profile.md --out "$FD_QS/init"
node tools/fdeing.mjs check --root "$FD_QS/init" --out "$FD_QS/report.json" --state-dir "$FD_QS/state"
node tools/fdeing.mjs verify --report "$FD_QS/report.json" --root "$FD_QS/init"
```

`--out` 必须落在 `--root` 之外。无基线时 `check` 判 `same`；带 `--baseline` 时比对覆盖，答「是」变「否」判 `regress`。
基线自身 verdict 为 `gates_fail`（或有红门）即拒用：报 `✗ 基线自身不可作回归基准`，退出码 `2`——先修本体或去掉 `--baseline` 单跑。
退出码：`0` same/cover · `1` 失败（gates_fail / regress / 运行期红 · 复算不一致 · 导出或报告写盘失败）· `2` 用法错误。
缺必填 flag（`export` 无 `--root`、`check` 无 `--root` 等）或 `--selftest` / `--version` 后带多余参数时打印用法并退出 2——这不是失败。

toy 输出含中文字段（如 `coverage: null（gates 红）`），属正常。
结构通过不等于语义通过：工具判表结构、引用与覆盖，不判本体对不对。

按目的读：[`handbook/00-start.md`](handbook/00-start.md)（起手）· [`handbook/02-boundary.md`](handbook/02-boundary.md)
（什么不是 FDEing）· [`handbook/08-ontology-scope.md`](handbook/08-ontology-scope.md)（建不建）·
[`toy/README.md`](toy/README.md)（故意不完整的示例）。

## 3. 家族位

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing)。
S1A = S1M + SEAL；FDEing 是方法论，RATCHET 是驱动者，均非加数。
仓名与边界以 [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md) 为准。

## 4. 下一步

- 手册：[`handbook/00-start.md`](handbook/00-start.md)。模板：[`templates/`](templates/README.md)。
- 工具：`node tools/fdeing.mjs`。判据基准：[`bench/`](bench/eval.py)。语料：[`corpus/`](corpus/)。
- 维护者：[AGENTS.md](AGENTS.md)、[CONTRIBUTING.md](CONTRIBUTING.md)、[`changelog/v1/v1.0.0.md`](changelog/v1/v1.0.0.md)。

MITNC-1.1 许可（源码开放，非 OSI 开源），见 `LICENSE` 与 `PATENTS`。

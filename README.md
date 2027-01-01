<p align="center">
  <img src="./sofagent.png" alt="sofagent-fdeing logo" width="120" />
</p>

# sofagent-fdeing

AI-era forward deployment: what goes to Agents, what stays human, how to prove it right. [中文](README_CN.md)

## 1. What this is

The FDEing methodology and the tools that turn it into readings, for people and agents rebuilding a piece of business
around AI. No models, no customer material. The handbook is Chinese-only, under [`handbook/`](handbook/00-start.md).

## 2. Quickstart

15-minute toy run from the repo root. Step 1 exits 1 by design (`gates_fail`); steps 2–4 exit 0. Each run uses a
fresh temp dir, so re-running never collides with a previous run's init dir:

```sh
FD_QS=$(mktemp -d)
node tools/fdeing.mjs check --root toy --state-dir "$FD_QS/state"
node tools/fdeing.mjs init --profile templates/profile.md --out "$FD_QS/init"
node tools/fdeing.mjs check --root "$FD_QS/init" --out "$FD_QS/report.json" --state-dir "$FD_QS/state"
node tools/fdeing.mjs verify --report "$FD_QS/report.json" --root "$FD_QS/init"
```

`--out` must sit outside `--root`. `check` prints `same` without a baseline; with `--baseline` it compares coverage
and returns `regress` when a yes becomes no. A baseline whose own verdict is `gates_fail` (or that has a red gate) is
refused: `✗ 基线自身不可作回归基准`, exit `2` — fix the ontology first or drop `--baseline`.

Exit codes: `0` same/cover · `1` failure (gates_fail / regress / runtime · verify mismatch · write/export failure) ·
`2` usage. Usage prints and exits `2` when a required flag is missing (`export` without `--root`, `check` without
`--root`, …) or when extra arguments follow `--selftest` / `--version` — not a failure.

Toy output carries Chinese field labels (e.g. `coverage: null（gates 红）`) — normal. Structure passing is not semantic
passing: the tools judge shape, references and coverage, not whether the ontology is right.

Read by goal: [`00-start.md`](handbook/00-start.md) (start) · [`02-boundary.md`](handbook/02-boundary.md)
(what is not FDEing) · [`08-ontology-scope.md`](handbook/08-ontology-scope.md) (build or not) ·
[`toy/README.md`](toy/README.md) (deliberately incomplete instance).

## 3. Family

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing).
S1A = S1M + SEAL; FDEing is the methodology, RATCHET the driver — neither is a summand.
Names and scope: [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md).

## 4. Next steps

- Handbook: [`handbook/00-start.md`](handbook/00-start.md). Templates: [`templates/`](templates/README.md).
- Tools: `node tools/fdeing.mjs`. Benchmark: [`bench/`](bench/eval.py). Corpus: [`corpus/`](corpus/).
- Maintainers: [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md),
  [`changelog/v1/v1.0.0.md`](changelog/v1/v1.0.0.md).

MITNC-1.1 licensed (source-available, not OSI open source); see `LICENSE` and `PATENTS`.

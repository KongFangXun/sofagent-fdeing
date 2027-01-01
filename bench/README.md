# bench

Criteria benchmark v1: 160 FDE rule-application items from public cases; text under MITNC-1.1, quotes not.

## 1. Positioning

It measures rule application, not generation: given a field situation and the rule that governs it,
decide what to do in one of two primitives, Choice · Noul. Items cover 30 decision points; criteria
body closed, situations from public cases. Readers are people and agents rebuilding their business. Four limits:

- No performance claim. Baselines are constant-only; §5's model ceiling is a reference, not a criterion.
- No criteria body. `criteria_ref` is an ID only; criteria text lives in an external SSOT, not shipped.
- No full primitive set. `score` holds 0 items; this volume tests choice and noul.
- No training corpus. Training data never enters this directory.

Every line carries canary `BENCH-CANARY-8f3a1c6e-4b27-4d59-9a10-7c2e5d84f1b3`; keeping it is requested, not required.

## 2. Four ways in

Four intents, one entry each; the third doubles as a wiring check.

| I want to | Use | Get |
|---|---|---|
| Judge whether this volume is worth downloading | `bench-v1.jsonl` | 160 lines, one item per line |
| Run a score | `eval.py` | Score by primitive; `--json` adds decision points |
| Sanity-check a scoring pipeline | Constant baselines, section 4 | A mismatch means wiring, not modelling |
| See which items actually separate models | `difficulty.json` | Three tiers T1/T2/T3 plus a per-item grade |

```sh
python3 bench/eval.py --items bench/bench-v1.jsonl --pred preds.jsonl
```

`preds.jsonl` holds one record per line, shaped `{"id": "...", "answer": "..."}`; formats sit in `eval.py` header.
`--json` adds breakdowns, `--selftest` proves the scorer, `--lint` checks the volume; a partial file scores itself.

## 3. Coverage and fields

Counts per point follow; none is zero, floor is 2; points with 4 items or fewer serve coverage only.

| dp | items | dp | items | dp | items |
| -- | -- | -- | -- | -- | -- |
| 1  | 6  | 11 | 6  | 21 | 2  |
| 2  | 7  | 12 | 4  | 22 | 6  |
| 3  | 3  | 13 | 4  | 23 | 7  |
| 4  | 4  | 14 | 2  | 24 | 8  |
| 5  | 5  | 15 | 10 | 25 | 4  |
| 6  | 5  | 16 | 5  | 26 | 5  |
| 7  | 6  | 17 | 7  | 27 | 5  |
| 8  | 7  | 18 | 5  | 28 | 5  |
| 9  | 3  | 19 | 6  | 29 | 6  |
| 10 | 7  | 20 | 6  | 30 | 4  |

Primitives: choice 106 · noul 54 · score 0. Fields: 17 common, listed in `eval.py` `REQUIRED` (15) plus
`signoff_date` and `signoff_basis`; choice adds `candidates`. `provenance` = `ai-drafted-<date>`: drafted by AI,
approved by a human. 160/160 signed off by the repository owner on 2026-11-13; `signoff_basis` = `owner-signed`.

15 of 106 choice items keep every candidate within 8 characters (recounted 2026-12-31 over all 160 items
in `bench/bench-v1.jsonl` by the repository maintainer's agent);
4 of those 15 echo verbatim (b0037 / b0074 / b0144 / b0213).
Counting rule for the 4: the question states `gold` as its own answer rather than as part of the 是否 phrase;
recomputed 2026-12-31 by the repository maintainer's agent.

## 4. Constant baselines

Four do-nothing baselines, recomputed 2026-11-14 over 160 items by the maintainer; preds by §4 rules, score
with `eval.py`. Per-run readings sit in `baseline.json`.

| Baseline | Score | Answer rule |
|---|---|---|
| Always first | 0.4062 | first candidate · noul no · first tier |
| Always last | 0.3812 | last candidate · noul yes · last tier |
| Random | 0.3831 | 10 seeds from 20261026, mean; range 0.3312–0.4562; per-seed archived |
| Longest then false | 0.3812 | longest candidate, ties by first · noul no |

Per-item expectation is 0.3896. All four rules land within 0.05 of the random mean; longest-then-false
sits below it. Option order is shuffled and distractor lengths matched, so neither carries signal;
random swings 0.125; reproducible with `random.Random(seed)`, uniform per item, jsonl order.

## 5. Volume shape

- Gold is the longest candidate (ties by first) in 32.1% (34/106); strict unique 29.2% (31/106); 13 items cite Palantir.
- Tiers T1 146 / T2 11 / T3 3 (2026-11-14, models x2, re-run); b0106/0184/0213/0231 missed by both.
- dp3/dp9 have 3, dp14/dp21 have 2 - none supports a per-point claim; nine points with 4 or fewer are coverage-only.
- Seven weak anchors (b0083/0107/0177/0184/0220/0221/0234) stay labelled, not cited as strong; b0223 is common-sense.
- Triples on one source: Deloitte b0079/b0223/b0231, Cox b0051/b0169/b0191.
- 15 items answerable from the question alone (`difficulty.json`); wording: convergence = trunk asset.
- Ceiling (2026-11-14, models x2, API): 0.9547 (611/640 total); T1 all-correct tier = 146 items.
  Not reproduced — executor unrecorded; models in `difficulty.json` (`reading.deepseek.models`); reference only.
- Two source notes (multi-item sources, source triples): `difficulty.json`.

## 6. Family position and license

Items ship with `sofagent-fdeing` (`bench/`); predictions live in the sibling repo sofagent-s1m.
License is MITNC-1.1 (`../LICENSE`),
a deliberate deviation from the CC BY 4.0 clause in the bench spec (reason: `../changelog/v1/v1.0.0.md` §1).
Quoted passages stay with their sources. Cite as `sofagent-fdeing bench-v1`; verify sha256 `c106c5d29302`.

# Step P — Python for data and statistics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the data pipeline and every statistical estimate, benchmark, score and calibration from TypeScript to Python, reproducing today's numbers exactly, while the TypeScript simulation and canvas stay as they are.

**Architecture:** A `python/` project (`aidm` package, managed by uv) owns the data build, estimates, forecast benchmarks, backtest scoring, ablation, gate and calibration. When it needs simulations it talks to one long-running TypeScript engine process (`scripts/engine/serve.ts`) over JSON lines. Estimates the engine used to compute for itself are written to `data/build/estimates.json`, which the engine reads. Parity fixtures exported from the TypeScript before each removal pin the ported numbers.

**Tech Stack:** Python 3.12 via uv; numpy, pandas, pydantic; pytest. TypeScript/Node 22 engine (unchanged), tsx, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-python-statistics-design.md` (and the main design `docs/superpowers/specs/2026-11-26-ai-demand-model-design.md`).

## Global Constraints

- Port first: during this plan Python reproduces today's numbers; no new methods (they are the spec's §6 upgrades, later).
- Parity: deterministic ports equal TypeScript within **1e-9 relative**; integer and categorical results (gate pass/fail, kept theories, chosen parameter values) exactly; `data/build` files byte-identical; `engine-baseline.json`, `engine-baseline-rules.json` and the gate numbers (held-out 15.5% games vs 17.0% rules; NVIDIA revenue 14.9%, Data Center 20.2%, hyperscaler capex 10.0%) unchanged.
- A mismatch is investigated, never tolerated: a TypeScript bug (fixed in Python, ledgered with before/after numbers, owner told) or a stated method difference (ledgered).
- After each port task, the TypeScript estimation code it replaces is deleted in that task; nothing is computed in both languages.
- File formats the engine and browser read do not change: `data/build/*.json`, `config/engine-params.json`, `config/theories.json`. New: `data/build/estimates.json` only.
- `npm run …` command names stay; they call Python through `scripts/py.mjs`. `npm test` runs Vitest and pytest.
- Python 3.12 (`python/.python-version`), dependencies pinned in `python/uv.lock`; code under `python/aidm/`, tests under `python/tests/`.
- JSON written by Python is formatted exactly as the TypeScript wrote it (`aidm.jsonio.dumps_js`).
- SEC user-agent stays `AI-Demand-Model research contact@example.com` (no personal details).
- The owner asked to save usage: execute inline (superpowers:executing-plans), no subagents.

## Where this plan departs from the design (rulings, to ledger at start)

- **Calibration search moves with scoring (Task 5), before the engine's estimates (Task 6)** — the design's §4.4 put it
  after them. It reuses the scoring code; moving it later would keep the TypeScript scoring alive only for it. Cost if
  wrong: none (same work, different order).
- **No `run_path` bridge op** — the baseline run stays the TypeScript `run-baseline.ts`; Python needs only backtest
  paths and estimation inputs. Added later if an upgrade needs it.
- **The AI-quality scaling slope (`scalingB`) has no code to move** — it is a single value with its fit written in its
  `source`; future refits are done in Python.
- **Export-policy fit and condition ranges are precomputed for a listed key set** (pipeline dates plus the dates Vitest
  uses), because they depend on the as-of date and start quarter; the engine stops with `estimate missing` outside it.
  Realisation rates are a step function over as-of dates, exact for any date.

## Review Focus

1. **The engine process throws or prints to stdout** (a stray `console.log`) — Python raises `EngineError` naming the request and the engine's message, never hangs, and the next request still works. (Task 2)
2. **Non-finite numbers** — a target with no rows has MAPE `NaN`; JavaScript writes `null`, Python's `json` writes invalid `NaN`. `dumps_js` must write `null` for NaN and ±Infinity. (Task 1)
3. **uv not installed on the owner's computer** — `npm run data:build` prints how to install uv and exits 1, instead of `uv: command not found`. (Task 1)
4. **An estimate key the precomputed file lacks** (a new as-of date or start) — the engine throws `estimate missing: <key> — run npm run data:build`, never silently computes or uses a neighbour. (Task 6)
5. **Parity fixtures after later legitimate changes** (Step B, upgrades) — fixtures hold frozen inputs and outputs of the ported functions, not live data, so they keep passing when the data or model change. (Task 3)

---

### Task 1: Python project, JS-compatible JSON, the `py` wrapper, CI

**Files:**
- Create: `python/pyproject.toml`, `python/.python-version` (`3.12`), `python/uv.lock`, `python/aidm/__init__.py`, `python/aidm/cli.py`, `python/aidm/jsonio.py`, `python/tests/test_jsonio.py`, `scripts/py.mjs`, `tests/py-wrapper.test.ts`
- Modify: `package.json` (`"test": "vitest run && node scripts/py.mjs test"`), `.github/workflows/pages.yml` (add `astral-sh/setup-uv` and `uv sync --project python` before `npm test`), `.gitignore` (`python/.venv/`, `__pycache__/`)

**Interfaces:**
- Produces:
  - `aidm.jsonio.dumps_js(obj, indent: int | None = None) -> str` — identical to `JSON.stringify(obj, null, indent)`: integral floats without `.0`, JavaScript exponent forms (`1e-7`, `1e+21`; decimal between 1e-6 and 1e21), NaN/±Infinity → `null`, non-ASCII escaped as lowercase `\uXXXX` (as `scripts/engine/json.ts` does).
  - `aidm.jsonio.write_json(path, obj, indent: int | None)` — `dumps_js(...) + "\n"`.
  - CLI `aidm <command>` (argparse subcommands; later tasks add them). `aidm test` runs pytest.
  - `scripts/py.mjs <args>`: runs `uv run --project python aidm <args>`; if `uv` is not on PATH, prints `Python tools need uv. Install it: https://docs.astral.sh/uv/getting-started/installation/ then run: uv sync --project python` and exits 1.
- pyproject: `name = "aidm"`, `requires-python = ">=3.12,<3.13"`, dependencies `numpy`, `pandas`, `pydantic`; dev group `pytest`; script `aidm = "aidm.cli:main"`.

- [ ] **Step 1: Write the failing tests**

```python
# python/tests/test_jsonio.py
import json, pathlib
from aidm.jsonio import dumps_js
ROOT = pathlib.Path(__file__).resolve().parents[2]

def test_numbers_like_javascript():
    assert dumps_js([118791.0, 0.000001, 1e-7, 1e21, 0.1 + 0.2, -0.0, 5]) == '[118791,0.000001,1e-7,1e+21,0.30000000000000004,0,5]'

def test_non_finite_is_null():  # Review Focus 2
    assert dumps_js({"a": float("nan"), "b": float("inf")}) == '{"a":null,"b":null}'

def test_committed_configs_round_trip_byte_identical():
    for f in ["config/engine-params.json", "config/theories.json", "config/power-regions.json"]:
        text = (ROOT / f).read_text()
        assert dumps_js(json.loads(text), indent=2) + "\n" == text
```

```ts
// tests/py-wrapper.test.ts — Review Focus 3
it('explains how to install uv when it is missing', () => {
  const r = spawnSync('node', ['scripts/py.mjs', 'test'], { env: { ...process.env, PATH: '/nonexistent' }, encoding: 'utf8' });
  expect(r.status).toBe(1);
  expect(r.stderr + r.stdout).toMatch(/Install it: https:\/\/docs\.astral\.sh\/uv/);
});
```

(`config/power-regions.json` was written by Python's `json.dump` in Step A; if its round trip fails only on formatting, rewrite it once with `write_json` and ledger it.)

- [ ] **Step 2: Run to verify they fail** — `cd python && uv run pytest -q` → FAIL (no module); `npx vitest run tests/py-wrapper.test.ts` → FAIL (no script).
- [ ] **Step 3: Implement** the project, `dumps_js`, the CLI skeleton, `py.mjs`, `package.json`, CI and `.gitignore`.
- [ ] **Step 4: Run** — `uv sync --project python && npm test`. Expected: Vitest all pass, pytest all pass.
- [ ] **Step 5: Commit** — `feat(python): aidm project, JS-compatible JSON, uv wrapper, CI`.

### Task 2: The engine bridge

**Files:**
- Create: `scripts/engine/serve.ts`, `src/engine/backtest-paths.ts`, `python/aidm/engine.py`, `python/tests/test_engine.py`
- Modify: `src/engine/backtest.ts` (move the model-forecast part of `rollingBacktest` into `backtestPaths`; `rollingBacktest` calls it so its results are unchanged)

**Interfaces:**
- Produces (TypeScript): `backtestPaths(build, params, origins, theories?) -> OriginPaths[]` where
  `OriginPaths = { origin; end; flagged: string[]; targets: Record<BacktestTarget, { hist: number[]; steps: { horizon; quarter; actual: number | null; model: number }[] }> }` — `hist` is the origin-known history exactly as `rollingBacktest` builds it; `actual` is `null` when not reported (keep `0` as `0`, as the turning-point logic distinguishes them); a target with empty `hist` is omitted.
- Produces (bridge): `serve.ts` loads build, params and theories once; reads one JSON request per line from stdin; replies one JSON line on stdout `{id, ok: true, result}` or `{id, ok: false, error}`; all engine logging goes to stderr. Ops: `ping`; `backtest_paths {origins, theories, params_override}` (override = `{key: value}` applied to the loaded params with the existing bounds check). Later tasks add `government_rows` and `condition_inputs`.
- Produces (Python): `aidm.engine.Engine` — context manager; `Engine.request(op: str, **payload) -> dict`; `Engine.backtest_paths(origins: list[str], theories: dict, params_override: dict | None = None) -> list[dict]`; raises `EngineError(op, message)`; restarts the process if it exits. Starts `npx tsx scripts/engine/serve.ts` with an argument list (no shell string), cwd = repo root.

- [ ] **Step 1: Write the failing tests**

```python
# python/tests/test_engine.py
def test_ping_and_paths(engine):
    assert engine.request("ping") == {"pong": True}
    paths = engine.backtest_paths(["2025Q1"], theories=load_theories())
    nv = paths[0]["targets"]["nvidiaRevenue"]
    assert paths[0]["origin"] == "2025Q1" and len(nv["hist"]) > 0 and nv["steps"][0]["horizon"] == 1

def test_engine_error_names_request_and_recovers(engine):  # Review Focus 1
    with pytest.raises(EngineError, match="unknown param: nope"):
        engine.backtest_paths(["2025Q1"], theories=load_theories(), params_override={"nope": 1})
    assert engine.request("ping") == {"pong": True}
```

Plus a Vitest test that `rollingBacktest` output is unchanged (compare to a JSON snapshot taken before the refactor, `tests/engine/fixtures/rolling-backtest-rules.json`).

- [ ] **Step 2: Run to verify they fail** — `cd python && uv run pytest tests/test_engine.py -q` → FAIL.
- [ ] **Step 3: Implement** `backtestPaths`, `serve.ts`, `Engine`.
- [ ] **Step 4: Run** — `npm test`. Expected: all pass; the rolling-backtest snapshot unchanged.
- [ ] **Step 5: Commit** — `feat: engine bridge (serve.ts) and aidm.engine client`.

### Task 3: Parity fixtures from the TypeScript

**Files:**
- Create: `scripts/engine/export-parity.ts`, `python/tests/fixtures/` (JSON files below), `python/tests/fixtures/README.md` (what each holds, when exported, the command)

Exported once, now, before any TypeScript estimation code is removed. Each file holds frozen **inputs and outputs** (Review Focus 5):

| File | Inputs | Outputs |
|---|---|---|
| `ets.json` | every `hist` from `backtestPaths` (rules and shipped games, all origins) | `ets(hist, 8)` |
| `backtest-rules.json`, `backtest-games.json` | the `backtestPaths` result | full `rollingBacktest` report (rows with naive/drift/ets, summary, turningPoints, flaggedOrigins) |
| `objective.json` | the games rows | `objective` of `fitRows`, `holdoutRows`, `decisionFitRows`, `validationRows` |
| `calibrate-small.json` | params, keys `['lambdaHyperscaler','kalmanQ']`, points 3, sweeps 1, origins `['2024Q2','2025Q1','2025Q3']`, all-on theories | `calibrateDecisions` result (changed values, fitMape, holdoutMape, tried) |
| `ablate-small.json` | same small origins; theories `peckingOrder`, `tobinsQ`, `herding` on, others off | `ablate` rows |
| `government.json` | `initGovernment` rows (features per option, actual) for the keys of Task 6, all 8 theory combinations, `govPriorSd` | `fitGovernment` result |
| `conditions.json` | each condition's estimation inputs at the latest build date | `historyVol` σ (hold-last) and starting log growth (trend-decay) |
| `realisation.json` | `realisation-*` series points | `realisationFactors(...).rates` at the as-of dates `2024-06-30`, `2025-06-30`, `2026-08-14`, latest |

- [ ] **Step 1:** Write `export-parity.ts` (exports the TypeScript functions' results; the small calibration and ablation keep the export under ~2 minutes).
- [ ] **Step 2: Run** — `npx tsx scripts/engine/export-parity.ts`. Expected: eight files written; README lists them with the export date and commit.
- [ ] **Step 3: Commit** — `test(python): parity fixtures exported from the TypeScript`.

### Task 4: Benchmarks and backtest scoring in Python

**Files:**
- Create: `python/aidm/backtest/__init__.py`, `benchmarks.py`, `scoring.py`, `report.py`, `python/tests/test_backtest.py`
- Modify: `scripts/engine/run-baseline.ts` (stop writing `data/build/backtest.json`), `package.json` (`engine:baseline` = `tsx scripts/engine/run-baseline.ts && node scripts/py.mjs backtest`), `python/aidm/cli.py` (`backtest`)

**Interfaces:**
- Consumes: `Engine.backtest_paths` (Task 2); fixtures (Task 3).
- Produces:
  - `benchmarks.ets(ys: Sequence[float], h: int) -> list[float]` (the same grid-searched Holt: α 0.1…0.95 step 0.05, β 0.05…0.95 step 0.05, one-step SSE; same loop order and float accumulation), `naive`, `drift` (last 5 points, as TypeScript).
  - `report.rolling_report(paths: list[dict]) -> dict` — the `BacktestReport` shape (rows, summary, turningPoints, flaggedOrigins, standard).
  - `scoring.mape(rows, key) -> float`, `scoring.objective(rows) -> float` (mean over `nvidiaRevenue`, `nvidiaDataCenter`, `hyperscalerCapex`), splits `fit_rows`, `holdout_rows`, `decision_fit_rows`, `validation_rows` with the TypeScript cut-offs (`FIT_ORIGINS` 2023Q1–2025Q2; fit ≤2025Q4; decision fit ≤2025Q2; validation 2025Q3–Q4; holdout ≥2026Q1).
  - `aidm backtest`: writes `data/build/backtest.json` exactly as `run-baseline.ts` did (same keys and formatting).

- [ ] **Step 1: Write the failing tests** — all read their inputs from the fixtures, never from a live engine run, so later data or model changes cannot break them (Review Focus 5): `test_ets_matches_typescript` (every fixture case within 1e-9 relative), `test_report_matches_typescript` (rules and games: rows, summary, turning points, flagged origins), `test_objective_and_splits_match`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npm run engine:baseline && git diff --exit-code data/build/backtest.json data/build/engine-baseline.json data/build/engine-baseline-rules.json && npm test`. Expected: no diff; all pass.
- [ ] **Step 5: Commit** — `feat(python): forecast benchmarks and backtest scoring`.

### Task 5: Ablation, gate and calibration search in Python; remove the TypeScript versions

**Files:**
- Create: `python/aidm/calibrate/__init__.py`, `search.py`, `ablation.py`, `python/tests/test_calibrate.py`
- Modify: `python/aidm/cli.py` (`ablate`, `calibrate`), `package.json` (`engine:ablate`, `engine:calibrate` → `node scripts/py.mjs …`)
- Delete: `scripts/engine/ablate.ts`, `scripts/engine/calibrate.ts`, `src/engine/ablation.ts`, `src/engine/calibrate.ts`; from `src/engine/backtest.ts` the benchmark and scoring code (`ets`, `mape`, summary, `rollingBacktest`) — keep `backtestPaths`, `asOfFor`, `latestBuildDate`, `BACKTEST_TARGETS`; Vitest tests of the deleted code (ported to pytest in Tasks 4–5)

**Interfaces:**
- Consumes: Task 2 `Engine`, Task 4 scoring.
- Produces:
  - `search.calibrate_decisions(engine, params: dict, keys: list[str], theories: dict, points: int, sweeps: int, origins: list[str]) -> dict` (`best`, `fitMape`, `holdoutMape`, `tried`) — the same coordinate search: factors `{3: [0.5, 1, 2], 5: [0.5, 0.75, 1, 1.5, 2]}` of the current value, clipped to min/max; an even grid over the bounds when the value is 0; strict improvement only; keys in the given order.
  - `search.calibrate_grid(engine, params, grid: dict[str, list[float]]) -> dict` (the old `engine:calibrate`, `CALIBRATION_GRID` as in `scripts/engine/calibrate.ts`).
  - `ablation.ablate(engine, params, theories, origins) -> list[dict]` (`ABLATION_MIN_GAIN = 0.5`), `ablation.backtest_gate(summary) -> dict` (`GATE_TARGETS` = NVIDIA revenue, Data Center, hyperscaler capex).
  - `aidm ablate`: the whole of today's `scripts/engine/ablate.ts` — `DECISION_KEYS` (copied verbatim), points 5, sweeps 2, ALL_ORIGINS, source labels `calibrated <date>, games-mode fit 2023Q1–2025Q2 (was …; prior: …)`, writes `config/engine-params.json`, `config/theories.json`, `data/build/ablation.json` in the same formats.

- [ ] **Step 1: Write the failing tests** — `test_small_calibration_matches_typescript`, `test_small_ablation_matches_typescript`, `test_gate` (from fixtures).
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement**, switch the npm scripts, delete the TypeScript.
- [ ] **Step 4: Full parity run** — `npm run engine:ablate && npm run engine:baseline && git diff --stat config data/build`. Expected: the only differences are date fields (`computed`, the calibration label date); gate `PASSED`, same kept theories, same parameter values. Then `npm test` all pass.
- [ ] **Step 5: Commit** — `feat(python): ablation, gate and calibration search; remove TypeScript versions`.

### Task 6: The engine's own estimates → `data/build/estimates.json`

**Files:**
- Create: `python/aidm/estimates/__init__.py`, `realisation.py`, `conditions.py`, `government.py`, `keys.py`, `build.py`, `python/tests/test_estimates.py`, `src/engine/estimates.ts`, `tests/engine/estimates.test.ts`
- Modify: `scripts/engine/serve.ts` (ops `government_rows {asOf, start}`, `condition_inputs {asOf}`), `src/engine/asof.ts` (`BuildFile` gains `'estimates'`; `BuildData.estimates?`), `src/engine/node-io.ts`, `src/engine/browser-input.ts` (trim to the latest as-of date and shipped combination), `src/engine/players/government.ts`, `src/engine/conditions.ts`, `src/engine/players/deals.ts`, `package.json` (`data:build` runs `aidm estimates` after the build)
- Delete: `fitGovernment`'s fitting loop, `historyVol` and the trend-decay starting-growth estimate in `conditions.ts`, the medians in `realisationFactors` (each replaced by a lookup)

**Interfaces:**
- `estimates.json` shape: `{ "realisation": [{ "from": "YYYY-MM-DD", "rates": {type: number}, "pooled": number }], "conditions": { "<asOf>": { "<conditionId>": { "sigma"?: number, "growth"?: number } } }, "government": { "<asOf>|<start>|<combo>": { "weights", "logLik", "hitRate", "directionRate", "moves" } } }` where `combo` is the three-digit on/off string of `publicInterest`, `publicChoice`, `pathDependence` (as today's `fitKey`).
- Realisation is a **step function over as-of dates** (a new entry at each date a `realisation-*` point becomes known): exact for any as-of date.
- Conditions and government are precomputed for the keys in `keys.py`: the latest build date (and its baseline start), every backtest origin's `asOfFor(origin)` with start `origin + 1`, all 8 combinations, plus `EXTRA_KEYS` — the (asOf, start) pairs Vitest uses (found by running Vitest with the lookup in strict mode; listed with the test that needs each).
- `src/engine/estimates.ts`: `realisationRates(b, asOf)`, `conditionEstimate(b, asOf, id)`, `governmentFit(b, asOf, start, combo)` — each throws `estimate missing: <key> — run npm run data:build` when absent (Review Focus 4).
- Python: `realisation.rates_at(series, as_of) -> dict` (MIN_CASES and pooled rule as `deals.ts`); `conditions.sigma(...)`, `conditions.start_growth(...)` (same formulas as `conditions.ts`); `government.fit(rows, combo, prior_sd) -> dict` (same gradient ascent: 2000 steps, rate 0.05, prior centred on 1 with sd `govPriorSd`, same loop order); `build.write_estimates(engine, build_dir)`.

- [ ] **Step 1: Write the failing tests** — Python: each estimate equals its Task 3 fixture within 1e-9 (`hitRate`, `moves` exactly). Vitest: the `estimate missing` error names the key for an absent `(asOf, start)`; every existing Vitest test passes with the keys in `keys.py` (`EXTRA_KEYS` lists each pair a test needs, with that test's name).
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement**; the engine switches to lookups; delete the TypeScript estimation code.
- [ ] **Step 4: Run** — `npm run data:build && npm run engine:baseline && git diff --exit-code data/build/engine-baseline.json data/build/engine-baseline-rules.json data/build/backtest.json && npm test`. Expected: no diff; all pass.
- [ ] **Step 5: Commit** — `feat: engine estimates precomputed in Python (estimates.json); remove TypeScript fits`.

### Task 7: The data pipeline in Python

**Files:**
- Create: `python/aidm/data/` — `schema.py` (pydantic models mirroring `src/data/schema.ts`), `csv_manual.py`, `xbrl.py`, `series.py`, `financials.py`, `deals.py`, `sites.py`, `entities.py`, `coverage.py`, `phase4.py`, `fetch_sec.py`, `fetch_fred.py`, `build.py`, `fresh.py`; `python/tests/test_data_*.py` (ports of `tests/*.test.ts` and `tests/data/*.test.ts` for the pipeline, same cases and fixtures in `tests/fixtures/`)
- Modify: `package.json` (`data:build`, `data:check-fresh`, and any `data:*` fetch/derive scripts → `node scripts/py.mjs data …`), CI
- Delete: `scripts/data/*`, pipeline modules in `src/data/` (`csv.ts`, `xbrl.ts`, `series.ts`, `manual-financials.ts`, `deals.ts`, `sites.ts`, `load-entities.ts`, `coverage.ts`, `phase4-derive.ts`) and their Vitest tests. Keep `src/data/schema.ts` and `src/data/quarters.ts` (the engine and app import them).

**Interfaces:**
- `aidm data build` writes every `data/build` file the TypeScript wrote (entities, financials, series, deals, sites, coverage, manifest; then `aidm estimates`), minified with `dumps_js` and a trailing newline, same sort orders, same error messages naming the file and row.
- `aidm data check-fresh` — same rule as `check-build-fresh.ts` (compare with `git show HEAD:…` after parsing; ignore manifest `builtAt`).
- `aidm data fetch-sec`, `fetch-fred`, `derive-phase4 [--fetch]` — same outputs and user-agent; network calls not unit-tested; parsing tested on the saved raw files.

- [ ] **Step 1: Write the failing tests** — the ported data tests; plus `test_build_byte_identical`: build into a temp directory and compare every file byte-for-byte with the committed `data/build` (manifest `builtAt` excepted).
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement**, switch the scripts, delete the TypeScript pipeline.
- [ ] **Step 4: Run** — `npm run data:build && npm run data:check-fresh && git diff --exit-code data/build ':!data/build/manifest.json' && npm test && npm run build`. Expected: no diff; all pass; the site builds.
- [ ] **Step 5: Commit** — `feat(python): data pipeline in Python; remove TypeScript pipeline`.

### Task 8: Owner set-up, final check, ledger

**Files:**
- Modify: `README.md` (section "Setting up on your computer": install Node 22+, Git, uv — the macOS/Linux and Windows one-line uv installers from docs.astral.sh — then `npm install` and `uv sync --project python`; "Everyday use": `npm run dev`; "Refresh data and recalibrate": `npm run data:build`, `npm run engine:ablate`, `npm run engine:baseline`), `docs/data/phase4-data.md` and `docs/data/power-data.md` (commands now Python), the main design §14 (pointer to this design)
- Create: `docs/superpowers/plans/2026-12-05-step-p-ledger.md` (copy of the progress ledger)

- [ ] **Step 1: Full run from clean** — `rm -rf python/.venv && uv sync --project python && npm run data:build && npm run engine:ablate && npm run engine:baseline && npm run data:check-fresh && npm test && npm run build`. Expected: all pass; gate PASSED with the same numbers as the Global Constraints (dates aside).
- [ ] **Step 2: Check nothing is computed twice** — `grep -rn "function ets\|fitGovernment\|historyVol\|calibrateDecisions" src scripts` returns nothing.
- [ ] **Step 3: Update README and docs; copy the ledger.**
- [ ] **Step 4: Commit and push** — `docs: Step P set-up and ledger`; `git push -u origin claude/gifted-knuth-kutpla`.

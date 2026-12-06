# Python for data and statistics — design

- Date: 2026-12-05
- Status: draft for the owner's approval
- Owner: the fund's investing manager (the user). Builders: Claude sessions.
- Extends: `docs/superpowers/specs/2026-11-26-ai-demand-model-design.md` (main design) and
  `docs/superpowers/specs/2026-12-01-power-credit-startups-design.md` (its "Later the same day" decisions). Where they
  differ, this document wins and says so. It replaces the main design's §14 "TypeScript throughout … no Python
  dependency".
- Place in the build order: **Step P**, after Step A (power, done) and before Step B (bankruptcy and contagion).

## 1. Intent

The owner wants the model to be as accurate as possible and has dropped speed and hosting as constraints (the tool runs
on the owner's computer). The model's statistics — forecast benchmarks, backtest scores, fits, calibration — were
written by hand in TypeScript. Python has mature, widely used libraries for exactly this work (NumPy, pandas, SciPy,
statsmodels, and later PyMC and SALib), and pandas makes the data pipeline simpler. Hand-written statistics are easier
to get subtly wrong. Phases 5–7 add much more statistics (default odds, sensitivity, Bayesian calibration, model
averaging), so the move happens now, before Step B.

The owner chose (2026-12-01, 2026-12-05):

- **Option A:** Python for data preparation and all statistics; TypeScript stays for the quarter-by-quarter simulation
  and the canvas.
- **Port first, then upgrade:** Python first reproduces today's numbers; methods are upgraded afterwards, one at a time,
  each rechecked against the backtest gate.
- **Python in charge, the TypeScript engine runs on request** (approach 1 below).

## 2. Goals, non-goals, anti-goals

**Goals**

- Every estimate made from data lives in Python, in one place: the data build, the forecast benchmarks, backtest
  scoring, the theory ablation and gate, the calibration search, and the estimates the engine now computes for itself
  (§4.3).
- During the port, every number Python produces equals today's TypeScript number (§5), or the difference is explained
  as a TypeScript bug or a stated method difference, and recorded.
- After the port, no estimate is computed in both languages: the TypeScript estimation code is deleted.
- The owner's commands stay the same (`npm run data:build`, `npm run engine:ablate`, `npm run engine:baseline`, …);
  they call Python underneath.
- After the port, a list of method upgrades (§6), each its own small step with the gate rerun.

**Non-goals**

- Porting the simulation engine or the canvas to Python (the owner chose option A, not B).
- Python in the browser.
- New methods during the port (they are §6 upgrades).
- Changing what the tool shows or how it is used.

**Anti-goals (failure even if it "works")**

- Results that change during the port without a recorded cause.
- Two implementations of the same estimate left in place after its port step ends.
- The owner having to edit code or read Python to use or update the tool.

## 3. Constraints

- Runs on the owner's computer (macOS or Windows) and in GitHub Actions. Python is installed with **uv**, which also
  installs the right Python version; one command to set up.
- Python 3.12; dependencies pinned in a lock file (`python/uv.lock`).
- The files the engine and the browser read keep their formats: `data/build/*.json`, `config/engine-params.json`,
  `config/theories.json`. New estimates go to one new file, `data/build/estimates.json` (§4.3).
- `data/build/engine-baseline-rules.json` stays byte-identical through the port (it is the rules-mode reference).
- The backtest gate is rerun at the end of each part and must still pass.
- Public data only, as before; the SEC user-agent stays generic (no personal details).

## 4. Design

### 4.1 Approach chosen

1. **Python in charge; the TypeScript engine runs on request (chosen, owner 2026-12-05).** Python owns the data build,
   estimates, benchmarks, scoring and calibration. When it needs simulations it sends settings to a long-running
   engine process and reads the results back.
2. TypeScript keeps the loops; Python only precomputes estimates and scores results from files — rejected: the
   calibration search, one of the things to move, would stay hand-written.
3. Python inside the browser engine (Pyodide) — rejected: slow and heavy, and the owner kept the simulation in
   TypeScript.

### 4.2 The bridge between Python and the engine

- `scripts/engine/serve.ts`: a long-running Node process (started by Python with `npx tsx`). It loads the build once,
  then reads one JSON request per line on stdin and writes one JSON reply per line on stdout.
- Requests (all deterministic, as the engine is):
  - `run_path`: one `runOnePath` with an as-of date, start quarter, theories, and parameter overrides → the run's
    target series (NVIDIA revenue, Data Center, hyperscaler capex, Anthropic revenue) and, when asked, the full result.
  - `backtest_paths`: the model's forecasts from each origin for each target (what `rollingBacktest` computes today
    *before* benchmarks and errors) → rows of origin, quarter, horizon, target, model value, actual.
- Python client: `aidm.engine.Engine` (start, request, close; restarts the process if it dies; reports engine errors
  with the request that caused them).
- Parameter overrides travel as `{key: value}`; the engine validates them against `config/engine-params.json` bounds,
  as today.

### 4.3 What moves to Python

| Today (TypeScript) | Moves to | Notes |
|---|---|---|
| Data pipeline: `scripts/data/*`, `src/data/*` (fetch SEC/FRED, XBRL parsing, manual CSVs, phase 4 derived series, deals, sites, coverage, freshness check) | `python/aidm/data/` | pandas; output `data/build/*.json` unchanged in content |
| Forecast benchmarks: naive, drift, Holt `ets()` in `src/engine/backtest.ts` | `python/aidm/backtest/benchmarks.py` | same algorithm (grid-searched Holt) during the port |
| Backtest scoring: MAPE, `beatsAllBenchmarks`, row splits (`fitRows`, `validationRows`, `holdoutRows`) in `backtest.ts`, `calibrate.ts` | `python/aidm/backtest/` | engine supplies model forecasts via `backtest_paths` |
| Ablation and gate: `src/engine/ablation.ts`, `scripts/engine/ablate.ts` | `python/aidm/calibrate/ablation.py` | writes `config/theories.json`, `data/build/ablation.json` as today |
| Calibration search: `calibrate`, `calibrateDecisions` in `calibrate.ts` | `python/aidm/calibrate/search.py` | same coordinate search during the port; writes `config/engine-params.json` |
| Export-policy fit: `fitGovernment` in `players/government.ts` (refitted inside the engine at each as-of date and theory combination) | `python/aidm/estimates/government.py` | precomputed per as-of date and per combination of the three theories it depends on |
| Condition ranges from history (volatility, log widening) in `conditions.ts` | `python/aidm/estimates/conditions.py` | precomputed per as-of date; paths themselves stay in TypeScript |
| Announced-deal realisation rates in `realisationFactors` (`players/deals.ts`) | `python/aidm/estimates/realisation.py` | rates per deal type per as-of date; applying them to deals stays in the engine |
| AI-quality scaling slope (`scalingB`) and other params "fitted from" data | `python/aidm/estimates/` | each fit written with its source to `config/engine-params.json` |

`data/build/estimates.json` holds every precomputed estimate keyed by as-of date (the latest build date and every
backtest origin's as-of date) and, where relevant, by theory combination. The engine reads it like the other build
files; when a needed key is missing it fails loudly, naming the key, rather than computing the estimate itself.

**Stays in TypeScript (simulation behaviour, not estimation):** the Kalman filters (companies learning during a run),
quantal choice, bargaining, game trees, prospect theory, the power model, every player and layer, the canvas, the
conditions panel.

### 4.4 Order of work (each part ends with its parity check, the TypeScript code removed, the gate rerun)

1. **Set-up and bridge:** `python/` project (uv, pytest), `serve.ts`, the `Engine` client, CI job.
2. **Benchmarks and backtest scoring**, then **ablation and gate**. The hand-written benchmark decides whether the model
   passes the gate, so it goes first.
3. **Estimates the engine computes for itself** (§4.3), into `estimates.json`; the engine switches to reading them.
4. **Calibration search.**
5. **Data pipeline** (largest, mechanical parity check).

### 4.5 Commands and set-up

- `npm run data:build`, `npm run data:check-fresh`, `npm run engine:ablate`, `npm run engine:calibrate`,
  `npm run engine:baseline` keep their names and call `uv run --project python aidm <command>`. `npm test` runs both
  Vitest and pytest.
- On the owner's computer, once: install uv (one command from astral.sh, written into the README), then `uv sync
  --project python`. The README gets the exact steps for macOS and Windows.
- GitHub Actions installs uv, runs pytest and the parity tests alongside the existing steps.

## 5. Parity: how "the same numbers" is checked

- **Deterministic ports** (benchmarks, scores, calibration search, ablation, government fit, realisation rates,
  condition ranges): equal to TypeScript within 1e-9 relative (floating-point order of operations may differ);
  integer and categorical results (gate pass/fail, kept theories, chosen parameter values) must match exactly.
- **Data build:** every `data/build` file equal to today's after parsing the JSON (the existing freshness check's
  rule — Python and JavaScript print some numbers differently, e.g. `118791.0` vs `118791`).
- **Whole model:** after each part, `engine-baseline.json` and `engine-baseline-rules.json` match today's, and the
  gate numbers (held-out 15.5% games vs 17.0% rules; NVIDIA revenue 14.9%, Data Center 20.2%, hyperscaler capex 10.0%
  as of 2026-12-01) are unchanged.
- **A mismatch** is investigated, not tolerated: either the TypeScript had a bug (fixed in the Python, recorded in the
  ledger with before/after numbers, and the owner told), or the methods differ in a stated way (recorded). Nothing is
  waved through.
- Parity tests run against fixtures exported from the TypeScript before its code is removed (`python/tests/fixtures/`),
  so they keep proving the port after the TypeScript is gone.

## 6. Upgrades after the port (each its own small step; gate rerun; owner told what changed)

1. **Forecast benchmarks:** statsmodels exponential smoothing (estimated, with damped trend) and an ARIMA benchmark,
   replacing the grid-searched Holt. A stronger benchmark makes the gate harder to pass — that is the point.
   **Done 2026-12-05:** Holt kept (the estimated forms were weaker), damped ETS and ARIMA added; gate still passes;
   ledger `plans/2026-12-05-step-p-upgrade1-ledger.md`.
2. **Backtest scoring:** add the scores the main design names but the code lacks — CRPS / quantile loss and
   interval coverage (main design §13) — once Step C gives ranges.
3. **Export-policy fit:** a statsmodels or PyMC multinomial logit with the same prior, with standard errors.
   **Done 2026-12-05:** exact Newton fit with Laplace standard errors (checked against sampling) instead of
   statsmodels/PyMC; ledger `plans/2026-12-05-step-p-upgrade3-ledger.md`.
4. **Condition ranges:** ranges from historical forecast errors where history allows (main design §8.6).
   **Done 2026-12-06:** past-error ranges chosen per condition by a real-time replay (VIX switched; credit spread and
   ten-year yield kept the random walk); ledger `plans/2026-12-06-step-p-upgrade4-ledger.md`.
5. **Calibration:** approximate Bayesian computation over the decision parameters (main design §13), shipping
   distributions rather than single values — prepares Step C.
   **Done 2026-12-06:** ABC-SMC on the shipped theories → `config/engine-param-posterior.json`; found the One path
   values fit worse than 95% of the posterior; ledger `plans/2026-12-06-step-p-upgrade5-ledger.md`.
6. Later phases use Python from the start: default odds (SciPy; QuantLib if needed) in Step B, sensitivity (SALib) and
   model averaging in Step C.

## 7. Decided by the owner

- Option A (2026-12-01); port first, then upgrade; Python in charge with the engine run on request (2026-12-05);
  runs locally; accuracy before speed.

## 8. Builder's calls (owner may override)

- uv and Python 3.12; package name `aidm`; code under `python/`.
- The bridge is JSON lines over stdin/stdout to one long-running Node process.
- One new file, `data/build/estimates.json`, keyed by as-of date (and theory combination where needed).
- Order of work as §4.4; the data pipeline last.
- Parity tolerance 1e-9 relative; parity fixtures exported before TypeScript code is removed.
- `npm` commands keep their names and call Python, so nothing changes for the owner except installing uv once.
- Kalman filters, quantal choice, bargaining and game trees stay in TypeScript as simulation behaviour.
- The browser bundle (`src/engine/browser-input.ts`, `virtual:engine-input`) carries `estimates.json` too, trimmed to
  the latest as-of date and the shipped theory combination.
- Builder check done by the author (no reviewer subagent, to save usage); no questions for the owner came out of it.

## 9. Left to the builder (in the plan)

- Module layout inside `python/aidm/` beyond §4.3; CLI framework; JSON schema validation library (e.g. pydantic).
- How `serve.ts` batches requests and how many engine processes Python runs in parallel (calibration may use several).
- Exact contents of the parity fixtures.

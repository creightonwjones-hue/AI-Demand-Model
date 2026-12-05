# Step P upgrade 1 — stronger forecast benchmarks (plan)

Spec: `docs/superpowers/specs/2026-12-05-python-statistics-design.md` §6 item 1. Ledger:
`2026-12-05-step-p-upgrade1-ledger.md`. Built inline, self-review only (owner: save usage).

## What the prototype showed (before building)

Benchmark error (MAPE, all backtest rows) on the committed backtest paths:

| Benchmark | NVIDIA revenue | Data Center | Hyperscaler capex |
|---|---|---|---|
| Holt, grid-searched (current "ETS") | 28.6 | 32.9 | 31.6 |
| statsmodels ETS, automatic choice by AICc | 52.2 | 53.3 | 36.9 |
| statsmodels ETS(A,A,N), estimated | 34.4 | 44.9 | 35.2 |
| statsmodels ETS(A,Ad,N), damped, estimated | 39.2 | 48.0 | 31.3 |
| ARIMA, d by KPSS test, p,q by AICc | 39.3 | 39.4 | 29.4 |
| ARIMA, d∈{1,2} and p,q≤2 by AICc | **23.7** | **32.5** | **26.3** |

Correction found while building: both ARIMA rows above skip the 2023Q1 origin (4 quarters of history, too short for
any order); scored with the drift fallback there, the shipped ARIMA gives 30.3 / 37.4 / 26.3. Like for like (without
2023Q1) ARIMA 23.7 / 32.5 / 21.2 against Holt 23.1 / 27.4 / 27.5 — ARIMA is the stronger bar on capex only.

So "replacing" the Holt with estimated exponential smoothing would make the gate *easier*, the opposite of the point.

## Builder's calls

- **Keep** the grid-searched Holt (it stays the `ets` key, shown as "Holt"). **Add** two benchmarks; the gate needs the
  model to beat all five (naive, drift, Holt, damped ETS, ARIMA). More benchmarks can only make the gate harder.
- **Damped ETS** (`etsDamped`): statsmodels `ETSModel` additive error, additive damped trend, fitted by maximum
  likelihood. Rarely the bar today; kept because it is the standard benchmark when growth slows. Falls back to the
  Holt if the fit fails or is not finite.
- **ARIMA** (`arima`): orders p,q ∈ {0,1,2}, d ∈ {1,2} (drift term when d=1), chosen by AICc. Choosing d by AICc
  compares likelihoods on differently differenced data (not textbook); the textbook KPSS rule gave a much weaker
  benchmark, so the stronger, stricter rule is used. An order is tried only when AICc is finite
  (observations − d − parameters − 1 > 0). With too little history (4 quarters) it falls back to a random walk with
  drift (last value + h × mean quarterly change).
- Benchmarks depend only on the history, so they are cached by history (calibration calls the report hundreds of
  times).
- The model's own numbers do not change; only the bar and possibly the gate verdict.

## Tasks

1. `benchmarks.py`: `ets_damped`, `arima` (+ cache); pytest first (linear series continued, short-history fallback,
   finite output, Holt fallback).
2. `report.py`: rows and summary gain `etsDamped` / `arima` and their MAPEs; `beatsAllBenchmarks` over five.
   Parity test keeps checking every old key against the TypeScript fixture.
3. TypeScript: types in `src/engine/backtest.ts`; engine-check table shows Holt, damped ETS, ARIMA ("Beats all five").
4. Rerun `npm run engine:ablate` then `npm run engine:baseline`; before/after table in the ledger; update handoff.

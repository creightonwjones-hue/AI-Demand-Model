# Parity fixtures (Step P Task 3)

Exported on 2026-12-05 at commit c2dccbb by `npx tsx scripts/engine/export-parity.ts`, from the TypeScript estimation code
before Python replaced it. The script was deleted with the TypeScript it exported from (Step P Task 5); it is in git
history at that commit. Python ports must reproduce the outputs within 1e-9 relative (integers and categories exactly).
Each file holds the **inputs** as well as the outputs, so the tests keep proving the port after the data or the model change.

| File | Inputs | Outputs |
|---|---|---|
| `ets.json` | every origin-known history from the rules and shipped-games backtests | Holt `ets(hist, 8)` |
| `backtest-rules.json`, `backtest-games.json` | the engine's `backtestPaths` for all origins | the full `rollingBacktest` report |
| `objective.json` | the games backtest rows | `objective` of all rows and of the fit / holdout / decision-fit / validation splits |
| `calibrate-small.json` | params, keys lambdaHyperscaler and kalmanQ, 3 points, 1 sweep, origins 2024Q2, 2025Q1, 2025Q3, all theories on | `calibrateDecisions` result |
| `ablate-small.json` | params, the same origins, only peckingOrder, tobinsQ and herding on | `ablate` rows |
| `government.json` | `governmentFitInputs` for the latest build date and every backtest origin × 8 theory combinations, `govPriorSd` | `fitGovernment` result |
| `conditions.json` | each condition's history and settings at the latest build date | volatility σ (hold-last) or starting log growth (trend-decay) |
| `realisation.json` | deal types and realisation points known at four as-of dates | rates per deal type |

`calibrate-small.json` and `ablate-small.json` run the live engine, so they record `fingerprint`, a hash of the build
files they ran on; their tests are skipped when the build has changed since (the other fixtures are pure inputs and outputs).

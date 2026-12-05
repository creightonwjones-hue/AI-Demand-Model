# Ledger — Step P upgrade 1: stronger forecast benchmarks
Plan: docs/superpowers/plans/2026-12-05-step-p-upgrade1-benchmarks.md. Spec: §6 item 1 of
docs/superpowers/specs/2026-12-05-python-statistics-design.md. Built inline; self-review only (owner: save usage).

Ruling: the grid-searched Holt is kept, not replaced — statsmodels' estimated exponential smoothing (automatic, plain
or damped) was weaker on every NVIDIA target (prototype table in the plan), so replacing it would have made the gate
easier. Damped ETS and ARIMA are added; the model must beat all five — cost if wrong: none (more benchmarks can only
make the gate harder).
Ruling: ARIMA's differencing order is chosen by AICc with p and q, not by a KPSS test — KPSS gave a much weaker
benchmark (39.3 / 39.4 / 29.4); comparing AICc across differencing orders is not textbook, recorded here — cost if
wrong: a slightly different ARIMA, still a stricter bar than KPSS.
Ruling: too little history for any ARIMA order (4 quarters, the 2023Q1 origin) → random walk with drift over the whole
history; damped ETS with under 4 quarters or a failed fit → the Holt.
Task 1: complete — benchmarks.py ets_damped / arima, cached by history; tests/test_benchmarks.py (6, watched failing first).
Task 2: complete — report rows and summary gain etsDamped / arima and their MAPEs; beatsAllBenchmarks over five. The
parity test still checks every old key against the TypeScript fixture; new test checks the five-way rule.
Task 3: complete — TypeScript types; engine-check table shows Holt, damped ETS, ARIMA ("Beats all five"); Vitest
engine-section test updated (watched failing on the old backtest.json).
Task 4: rerun — `npm run engine:ablate` (123 s): calibration changed nothing, same kept theories, gate PASSED, games
mode; `npm run engine:baseline`: fit 14.9%, held-out 15.5%. config/*.json and engine-baseline*.json unchanged (the
model's numbers do not depend on the benchmarks). Tests: Vitest 426, pytest 95; site builds.

Before / after (MAPE %, all backtest rows; model unchanged):

| Target | Model (games) | Best benchmark before | Best benchmark after | Holt | Damped ETS | ARIMA | Margin before → after |
|---|---|---|---|---|---|---|---|
| NVIDIA revenue | 14.9 | 28.6 Holt | 28.6 Holt | 28.6 | 39.2 | 30.3 | 13.7 → 13.7 |
| NVIDIA Data Center | 20.2 | 32.9 Holt | 32.9 Holt | 32.9 | 48.0 | 37.4 | 12.7 → 12.7 |
| Hyperscaler capex | 10.0 | 27.8 drift | 26.3 ARIMA | 31.6 | 31.3 | 26.3 | 17.8 → 16.3 |

Rules mode (reference): capex margin 2.4 → 1.0 points (25.3 against 26.3) — the rules only just pass on capex now.
Note: the 2023Q1 origin (4 quarters of falling history before the boom) costs every trend benchmark heavily
(ARIMA 74–87% there); without it ARIMA is 23.7 / 32.5 / 21.2 and Holt 23.1 / 27.4 / 27.5.
Final: review: self-review only — the owner asked to save usage (no subagents).

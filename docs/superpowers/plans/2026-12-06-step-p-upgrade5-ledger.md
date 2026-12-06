# Ledger — Step P upgrade 5: Bayesian calibration (ABC) of the decision settings
Plan: docs/superpowers/plans/2026-12-06-step-p-upgrade5-abc.md. Spec: §6 item 5. Built inline; self-review only
(owner: save usage).

Ruling: ABC-SMC written in-house (numpy) rather than a library (pyabc, ELFI): small (~120 lines), batch-independent
seeded results, and the engine pool fits it directly — cost if wrong: none (toy tests check it recovers known answers).
Ruling: calibrated on the shipped theories, not "all on" as the coordinate search did.
Ruling: each generation draws from its own random stream (seed, generation); candidates evaluated past the n-th
acceptance are discarded, so batch size and timing never change the answer.
Ruling: a failed score (NaN) counts as infinitely far.
Task 1: complete — calibrate/abc.py; tests/test_abc.py toy tests (5, watched failing first; one test fixed: generation 0
has no tolerance).
Task 2: complete — calibrate/abc_run.py (4 engine processes, inert screen, posterior file), `aidm abc`,
`npm run engine:abc`; live-engine test (written together with the module — not watched failing first).
Task 3: run — `npm run engine:abc`: 6,669 engine runs in 14 min (4 cores), 6 generations, tolerance 16.5% → 12.3%,
last acceptance 6.5%, effective sample size 165 of 200. Wrote config/engine-param-posterior.json (new).
config/engine-params.json, theories, gate and all build files unchanged. Tests: Vitest 430, pytest 114.

Results (MAPE %, games mode, shipped theories):

| | Fit (target quarters ≤2025Q2) | Validation (2025Q3–Q4) | Held out (2026) |
|---|---|---|---|
| One path values (today) | 15.00 | 14.41 | 15.52 |
| Posterior, weighted mean | 11.97 | 10.94 | 12.74 |
| Posterior, 5th–95th percentile | 11.1–12.3 | 9.8–12.9 | 11.4–15.7 |
| Best particle | 10.24 | 10.11 | 11.56 |

- **Today's single values sit outside the good region:** 95% of the posterior fits better than they do, and the
  posterior is also better on validation and on 2026, which it never saw. Cause: the One path values were fitted with
  every theory switched on (2026-12-01); ablation then switched 15 theories off without refitting.
- **16 of 22 settings do nothing in the shipped configuration** (their theories are off): leverageCost, empireWeight,
  customChipCostRatio, lambdaDebtCloud, collateralHaircut, ocfMultiple, reputationCost, distressFundingCost, betaQuality,
  scarcityPremium, investmentLeverage, capacityCostPerUnit, overcapacityCost, kalmanQ, kalmanR, entryCost.
- **The six that matter are not pinned down one by one** (90% width / prior width, 1 = no information): qWeight 0.81,
  behindPenalty 0.92, switchingCost 0.96, relationshipWeight 0.99, demandGrowthSpread 1.00, lambdaHyperscaler 1.01.
  The data constrains combinations: behindPenalty and qWeight trade off (correlation −0.87 on the log scale); fit
  improves with higher behindPenalty (−0.65) and lower qWeight (+0.62).
- Posterior medians: lambdaHyperscaler 25.6 (now 20), behindPenalty 0.35 (0.5), qWeight 0.035 (0.02), switchingCost
  0.106 (0.1125), demandGrowthSpread 0.40 (0.675), relationshipWeight 0.50 (0.5).

Not done (owner's call): One path still uses today's values. Refitting them on the shipped theories (or adopting the
best particle) would change the gate numbers and possibly which theories are kept — its own step.
Final: review: self-review only — the owner asked to save usage (no subagents).

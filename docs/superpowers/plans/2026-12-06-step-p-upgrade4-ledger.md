# Ledger — Step P upgrade 4: condition ranges from past forecast errors
Plan: docs/superpowers/plans/2026-12-06-step-p-upgrade4-condition-ranges.md. Spec: §6 item 4. Built inline;
self-review only (owner: save usage).

Ruling: the data picks the range per condition and as-of date — a real-time replay inside the condition's own known
history (origins with ≥ 60 quarters before them; horizons 1, 2, 4, 8, 12, 16; 90% interval score). Set before seeing
the real verdicts and not tuned afterwards.
Ruling: error tails cut at Φ(k) with k = holdLastRangeK (1.645 → 95.0%/5.0%), each tail includes 0 so the default path
lies inside, tails never narrow with the horizon, √h growth beyond the longest horizon with ≥ 20 errors.
Ruling: the range source shown on hover states which range is used and both replay scores; when the random walk wins
it says the error range "scored worse ... so this one is kept".
Task 1: complete — conditions.py error_band / range_check; estimate(inputs, k); tests/test_condition_ranges.py (8,
watched failing first; one test fixed: Φ(1.645) is 0.95002, not 0.95).
Task 2: complete — estimates schema gains errorBand / rangeCheck; conditions.ts errorBand helper and range-source text;
3 Vitest tests (watched failing first).
Task 3: rerun — estimates rebuilt (19 dates); `npm run engine:ablate` (110 s): calibration changed nothing, gate PASSED,
games mode; ablation.json differs only by its run date; backtest*.json and engine-baseline*.json byte-identical (no
engine decision reads a condition's range). Tests: Vitest 430, pytest 108; site builds.

Before / after (as of 2026-11-30):
- Same verdict at all 19 as-of dates: equitySentiment (VIX) → past-error range; creditSpread and riskFree keep the
  random-walk range; the other nine conditions have too little history (unchanged).
- Replay scores (lower is better; past errors vs random walk): VIX 1.90 vs 2.18 (87 origins); credit spread 4.53 vs
  4.30 (103); ten-year yield 8.89 vs 6.54 (199).
- VIX range as a multiple of the default path, before → after: 1 quarter ahead ×0.77–1.30 → ×0.77–1.40 (spikes up are
  bigger than falls); 4 quarters ×0.59–1.69 → ×0.57–1.72; 8 quarters ×0.48–2.10 → ×0.50–1.85; 16 quarters
  ×0.35–2.85 → ×0.44–2.37 (stops widening: VIX returns toward normal).
- Sensitivity: credit spread switches to the past-error range if the replay starts at 80+ quarters of history (it then
  leaves out the 1990s–2000s origins whose past errors had never seen 2008): 4.28 vs 4.44 at 80, 2.19 vs 2.95 at 100.
  VIX switches and ten-year yields stay at every start from 40 to 120 quarters.
Final: review: self-review only — the owner asked to save usage (no subagents).

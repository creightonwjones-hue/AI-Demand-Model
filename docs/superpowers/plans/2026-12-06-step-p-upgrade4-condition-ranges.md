# Step P upgrade 4 — condition ranges from past forecast errors (plan)

Spec: `docs/superpowers/specs/2026-12-05-python-statistics-design.md` §6 item 4 (main design §8.6: "the spread comes
from historical forecast errors for that kind of input"). Ledger: `2026-12-06-step-p-upgrade4-ledger.md`. Built
inline, self-review only (owner: save usage).

## Today

Hold-last conditions get a 90% range of ±1.645 σ √h, σ = root-mean-square quarterly move over the last 20 quarters
(a random walk). Trend-decay and published conditions use assumed log-widening settings. Ranges are shown on the
canvas and kept for Step C; no engine decision reads them, so the gate cannot move.

## Which conditions have enough history

Only three: creditSpread (BAA10Y, 164 quarters), riskFree (DGS10, 260), equitySentiment (VIX, 148). Labour
substitution has 16 quarters, the rest 0–7 (or a published path). The others keep today's ranges.

## Prototype (real-time replay: at each past quarter with 100+ quarters before it, each method built from data known
then; scored on what happened 1, 2, 4, 8, 12, 16 quarters later)

90% interval score (width + 20 × miss distance; lower is better), mean over horizons:

| Condition | Random walk (today) | Past errors, last 20 years | Past errors, full history |
|---|---|---|---|
| creditSpread | 2.98 | 2.46 | **2.19** |
| riskFree | **4.40** | 5.57 | 4.86 |
| equitySentiment | 2.01 | 1.54 | **1.51** |

Credit spreads and VIX mean-revert, so past errors stop widening after about two years while a random walk keeps
widening; ten-year yields behave close to a random walk, so the random walk wins there at long horizons.

## Builder's calls

- **Error range:** for horizon h, the errors of "hold the last value" over every past quarter in the condition's
  history (log for log conditions), cut at the 5th and 95th percentiles (the same 90% as `holdLastRangeK` = 1.645;
  the level is Φ(k)). The default path always lies inside (each tail at least 0); widths never shrink with h; beyond
  the longest horizon with ≥ 20 errors, the last width grows with √h.
- **The data picks the method, per condition and as-of date:** the same real-time replay as above, inside the
  condition's own history known at the as-of date (origins with ≥ 60 quarters before them, horizons 1, 2, 4, 8, 12,
  16); the error range is used only if its mean interval score is lower. With fewer than 20 replay origins: random walk.
- Python (`aidm/estimates/conditions.py`) computes it; `estimates.json` gains, per hold-last condition, `errorBand`
  (`lo`, `hi` per horizon, `origins`, and both scores) or nothing. The engine uses `errorBand` when present and says
  so in the range source shown on hover.

## Tasks

1. Python: error band + replay choice; pytest first (random walk input → random walk chosen; mean-reverting input →
   error band chosen and narrower at long horizons; path inside band; widths non-decreasing; short history → none).
2. TypeScript: schema; `volBand` uses the error band; range-source text; Vitest first.
3. Rebuild estimates; rerun ablate + baseline (expect identical scores); before/after widths in the ledger; handoff.

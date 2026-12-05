# Ledger — Step P upgrade 3: export-policy fit with standard errors
Plan: docs/superpowers/plans/2026-12-05-step-p-upgrade3-export-fit.md. Spec: §6 item 3. Built inline; self-review only
(owner: save usage).

Ruling: not statsmodels or PyMC — statsmodels has no multinomial logit with choice-specific features and a prior; PyMC
is a large install that would sample 136 fits on every data build. Newton's method on the exact log posterior
(concave: one optimum) with the Laplace approximation for standard errors; a test checks the errors against
Metropolis sampling (within 15%; prototype: 4–8%) — cost if wrong: errors slightly narrow where the posterior is
skewed (sampled means sit ~0.07 above the optimum on the shipped fit).
Ruling: convergence when the Newton step is below 1e-8 in every weight, or no improvement is measurable in floating
point with a step below 1e-6 (the gradient floor from rounding is ~1e-9); anything else raises.
Ruling: `aidm estimates` moves an old estimates.json aside while it runs (the engine validates the file at start, but
the input-gathering ops never read it), and puts it back if the build fails.
Task 1: complete — government.py Newton fit, `sd` and `cov`; tests/test_government_fit.py (5, watched failing first).
The old exact-parity test became: within 1e-3 of the old fit and never lower on the posterior.
Task 2: complete — estimates schema/type gain `sd`, `cov`; the US decision's reason line ends "weights ± one standard
error: status quo 1.33 ± 0.48, momentum 0.86 ± 0.46" (Vitest first, watched failing).
Task 3: rerun — `aidm estimates` (136 fits), `npm run engine:ablate` (117 s): calibration changed nothing, same kept
theories, gate PASSED, games mode; ablation.json, backtest.json, backtest-rules.json, engine-baseline-rules.json
byte-identical; engine-baseline.json changes only in the reason text and by at most 2.7e-9 relative (US government
payoffs). Tests: Vitest 427, pytest 100; site builds.

Before / after:
- Old fit had converged except in a few theory combinations: largest weight change 0.0005 (all on, election
  1.8827 → 1.8833). No hit or direction rate changed.
- Shipped fit (as of 2026-11-30, path dependence only): status quo 1.33 ± 0.48, momentum 0.86 ± 0.46 (prior ± 1).
  The 7 past rule changes roughly halve the uncertainty the prior allowed; both weights are about 2 standard errors
  from zero but under 1 from the prior's centre (1), so the data cannot tell them from "equal weights".
- All theories on: security 0.18 ± 0.12, China revenue 0.86 ± 0.77, election 1.88 ± 0.85, status quo 1.14 ± 0.55,
  momentum 0.54 ± 0.53 — China revenue and momentum are within about one error of zero.
- Gate, backtest errors and all scored numbers: unchanged (15.5% games vs 17.0% rules held out).
Final: review: self-review only — the owner asked to save usage (no subagents).

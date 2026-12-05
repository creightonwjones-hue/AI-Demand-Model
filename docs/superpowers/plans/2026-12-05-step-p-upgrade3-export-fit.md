# Step P upgrade 3 — export-policy fit with standard errors (plan)

Spec: `docs/superpowers/specs/2026-12-05-python-statistics-design.md` §6 item 3. Ledger:
`2026-12-05-step-p-upgrade3-ledger.md`. Built inline, self-review only (owner: save usage).

## What the prototype showed

On the shipped fit (as of 2026-11-30, start 2026Q3, path dependence only; 18 quarters, 7 rule changes) and two other
theory combinations:
- The old fit (2,000 gradient steps) had already converged: weights equal the exact optimum to ~1e-7. Point
  estimates will not change in any meaningful way.
- Standard errors from the curvature at the optimum (Laplace approximation) agree with a brute-force check
  (Metropolis sampling, 55,000 draws) to within ~10%: status quo 1.33 ± 0.48 (sampling: ± 0.50), momentum
  0.86 ± 0.46 (± 0.47). The sampled means sit slightly above the optimum (1.41, 0.93) — the posterior is a little skewed.

## Builder's calls

- **Not statsmodels or PyMC** (the spec named them). statsmodels has no multinomial logit with choice-specific features
  and a prior; PyMC is a large install and would run MCMC for 136 fits on every data build. Instead: Newton's method on
  the exact log posterior (it is concave, so the optimum is unique), with analytic gradient and Hessian, and the
  Laplace approximation for standard errors — checked against sampling in a test.
- Same model and prior as before (normal, centred on equal weights 1, sd `govPriorSd`); weights for switched-off
  theories stay 0 with error 0.
- `estimates.json` gains per fit `sd` (one per weight) and `cov` (7×7 in weight order) — `cov` lets Step C draw
  correlated weights for the 2,000 runs.
- The US decision's reason line on the canvas adds the weights with their ± one standard error.

## Tasks

1. `government.py`: Newton fit + `sd`/`cov`; pytest first (converges where gradient is zero; matches old fit; no data →
   weights 1, sd = prior sd; sd matches a finite-difference Hessian; sampling check within 15%).
2. TypeScript: schema/type gain `sd`, `cov`; reason line shows ± errors; Vitest first.
3. `npm run data:build`, `npm run engine:ablate`, `npm run engine:baseline`; before/after in the ledger; handoff.

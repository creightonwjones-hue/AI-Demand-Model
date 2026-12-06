# Step P upgrade 5 — Bayesian calibration (ABC) of the decision settings (plan)

Spec: `docs/superpowers/specs/2026-12-05-python-statistics-design.md` §6 item 5 ("approximate Bayesian computation over
the decision parameters, shipping distributions rather than single values — prepares Step C"). Ledger:
`2026-12-06-step-p-upgrade5-ledger.md`. Built inline, self-review only (owner: save usage).

## What it is

Instead of one best value per decision setting, a cloud of 200 weighted parameter sets ("particles") that all
reproduce the 2023Q1–2025Q2 backtest about as well as each other. Where the cloud is narrow the data pins a setting
down; where it stays as wide as the starting range the data says nothing about it. Step C will draw its 2,000 runs
from this cloud.

## Builder's calls

- **Method: ABC-SMC** (population Monte Carlo; Beaumont et al. 2009, Toni et al. 2009): 200 particles; each
  generation's tolerance is the median distance of the last; Gaussian proposal with twice the weighted covariance
  (log scale); importance weights prior / proposal mixture. Stops after 6 generations, at 8,000 engine runs, or when
  under 3% of proposals are accepted. Seeded, so reruns give the same answer.
- **Distance:** the same score the existing search minimises: mean MAPE over the three scored targets, target quarters
  to 2025Q2, games-mode rolling backtest. 2025Q3–Q4 (validation) and 2026 (held out) are recorded per particle, never
  used for fitting.
- **Configuration:** the shipped theories (`config/theories.json`), not "all on" as the coordinate search used — the
  distribution is for what Step C runs.
- **Prior:** each of the 22 settings independently log-uniform from ¼× to 4× its current value, inside its min/max.
  Caveat: the current values were themselves fitted on these quarters, so the prior is centred with a look at the data;
  the range (16-fold) is wide enough that this matters little, and the ledger reports where posteriors sit against it.
- **Inert settings:** a setting whose ¼× and 4× values give the same backtest rows as the current value is not used by
  the shipped theories; it is left at its prior and listed as such (not sampled, saving runs).
- **Engine runs in parallel:** 4 engine processes (one per core), batches proposed in order and accepted in order, so
  the result does not depend on timing.
- **What changes:** a new file `config/engine-param-posterior.json` (particles, weights, generations, per-setting
  summary). `config/engine-params.json` (One path) and the gate are unchanged.
- **Command:** `npm run engine:abc` → `aidm abc` (minutes, not part of `data:build`).

## Tasks

1. `aidm/calibrate/abc.py`: prior from params, inert screen, ABC-SMC core over a batch distance function; pytest first
   on toy problems (posterior concentrates on the truth, respects bounds, deterministic, weights sum to 1, inert
   settings left at the prior).
2. Parallel engine pool + `aidm abc` command + `npm run engine:abc`; small live-engine test.
3. Run it; before/after (point fit vs posterior; which settings the data pins down) in the ledger; handoff.

# Hyperscaler restraint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (owner: inline, no subagents, self-review only). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The four cash-funded hyperscalers decide capex with a real-options "build now or wait" core, contestedness-scaled fear of missing out, and sourced "caught out" warning signs, so the model works out its own turn from race to caution, per company, and shows why on the canvas.

**Architecture:** Python adds the data (depreciation, operating income, cloud-segment revenue, two new conditions, bust series, consensus, daily prices) and the statistics (demand σ and drift, investor reaction, bust shapes) to `estimates.json`. TypeScript adds per-firm signals to the hyperscaler context, the new utility parts in `capexOptions`, turn events, and the canvas. Calibration gets recency weights, per-firm shrinkage, a bust constraint, a frozen start and a reversed ablation rule for the caution theories; then calibrate → ablate → refit once.

**Tech Stack:** TypeScript (Vitest, zod), Python 3 via uv (`aidm`, pytest, numpy, statsmodels), JSON configs.

**Spec:** `docs/superpowers/specs/2026-12-19-hyperscaler-restraint-design.md`

## Global Constraints

- Python owns all statistics; the engine never estimates; a missing estimate stops the run with "estimate missing" naming the key.
- One path stays deterministic; only the model decides; no forced outcomes; no date or switch sets the turn.
- Every unsourced weight or threshold is a labelled assumption in `config/engine-params.json` (`"source": "assumption (builder's call, restraint design §…)"`), with `min`/`max`.
- Scope: `microsoft`, `alphabet`, `amazon`, `meta` only (`CASH_FUNDED`). Oracle and neoclouds unchanged.
- Gate unchanged: games mode beats all five benchmarks on nvidiaRevenue, nvidiaDataCenter, hyperscalerCapex; held-out 2026.
- Consensus is shown, never fitted.
- New data rows carry source URL, title, date known (`as_known_at`), retrieved, status (`primary`, `primary-company`, `secondary`).
- Commits end with the two attribution lines; no model identifier in any repo artifact; push to `claude/gifted-knuth-kutpla` only.
- After every task: `npm test` green (Vitest + pytest) before commit, except where a task says a known failure is expected.

## Review Focus

1. A firm with missing SEC history (no depreciation, OCF ≤ 0, NaN usual ratio) — expect that signal = 0 with a "not measured" note, never NaN utility. Test in Task 4.
2. δ ≤ 0 or σ → 0 in the β formula (boom; flat history) — expect floor/cap to bind, premium finite, binding reported in the record. Test in Task 5.
3. A firm defaults or goes inactive mid-run — contestedness shares renormalise over the remaining firms; no division by zero. Test in Task 4.
4. Rules mode and theories switched off — `realOptions`/`caughtOut` off gives exactly today's utilities (parity). Test in Task 5.
5. Backtest origins in 2023 (short history) — demand and investor estimates exist for every pipeline as-of date, or fall back with a stated reason instead of crashing. Test in Task 3.

---

### Task 1: Raw data — SEC depreciation, operating income, cloud segments; FRED busts; manual series

**Files:**
- Modify: `config/sec-metrics.json`, `python/aidm/data/schema.py` (METRICS), `config/fred-series.json`, `data/manual/series.csv`, `data/manual/financials.csv`
- Test: `python/tests/test_restraint_data.py`

**Interfaces:**
- Produces: metrics `depreciation` (us-gaap `DepreciationDepletionAndAmortization`, `DepreciationAndAmortization`, `Depreciation`) and `operatingIncome` (`OperatingIncomeLoss`) in `series.json`/financials for the four firms; `segmentRevenue` rows with segment `AI demand proxy` = Microsoft Intelligent Cloud, Google Cloud, AWS (Meta: none; Task 3 uses total revenue); FRED series of kind `"bust"`; manual series ids `transformer-lead-weeks-nerc`, `transformer-lead-weeks-woodmac-power`, `transformer-lead-weeks-woodmac-gsu`, `dc-opposition-usd-dcw`, `consensus-capex-growth-cy2026|2027|2028`.

- [ ] **Step 1: Write failing tests** `test_sec_has_depreciation_and_operating_income` (each of the 4 firms has ≥ 8 quarters of both after `uv run --project python aidm data`), `test_cloud_segment_rows_exist` (microsoft, alphabet, amazon ≥ 8 quarters), `test_bust_series_cover_their_busts` (telecom series covers 1995Q1–2005Q4, shale 2010Q1–2018Q4), `test_manual_restraint_series_sourced` (every row of the new manual ids has source_url, as_known_at, status; `dc-opposition-usd-dcw` has values 98e9 at 2025Q2 and 130e9 at 2026Q1).
- [ ] **Step 2: Run** `uv run --project python pytest python/tests/test_restraint_data.py -v` → FAIL.
- [ ] **Step 3: Add the SEC tags and METRICS entries.** Cloud segments: try XBRL segment facts through the existing segment path in `python/aidm/data/loaders.py` (~line 277); where none exist, add rows to `data/manual/financials.csv` from the 10-Q/10-K segment notes (status `primary-company`).
- [ ] **Step 4: Pick the FRED bust series** on fred.stlouisfed.org: quarterly nominal private fixed investment in communication equipment (telecom bust) and in mining exploration, shafts and wells or oil-and-gas mining structures (shale bust). Add to `config/fred-series.json` with `"kind": "bust"`; record the IDs and why in the ledger.
- [ ] **Step 5: Add manual rows** — transformer: NERC 2024 State of Reliability (~120 weeks; note largest units up to ~210), Wood Mackenzie Q2 2025 (~128 power, ~144 GSU) via trade press, status `secondary`; opposition: Data Center Watch (~$64B 2023–early-2025 cumulative spread as a note, ~$98B 2025Q2, ~$130B 2026Q1, ~$68B 2026Q2); consensus capex growth 2026–2028 from the original reports (verify JPMorgan / DoubleLine / TMT Finance; a figure not found in an original is `secondary` with the citing page). Search with WebSearch; record every source in the ledger.
- [ ] **Step 6: Run** `npm run data` (or the repo's data command) and the tests → PASS; `npm test` green.
- [ ] **Step 7: Commit** `data: depreciation, operating income, cloud segments, bust series, transformer, opposition, consensus`.

### Task 2: Two new conditions — transformer lead time, data-centre opposition

**Files:**
- Modify: `config/conditions.json`, `config/condition-bounds.json`, `src/engine/types.ts` (Conditions keys), `config/engine-params.json` (no-data and fallback-vol params)
- Test: `tests/engine/conditions.test.ts`

**Interfaces:**
- Produces: `c.transformerLeadWeeks.values[q]` (weeks) and `c.dcOppositionUsd.values[q]` (US$ per quarter), hold-last, `rangeMethod: "volatility"`, `volMode: "log"`, `bounds.min: 0`; range label states "spread across sources" (transformer) and "Data Center Watch counts projects where opposition played a role" (opposition). Params `transformerNoDataWeeks` 120, `transformerFallbackQuarterlyLogVol`, `dcOppositionNoDataUsd` 0, `dcOppositionFallbackQuarterlyLogVol` (assumptions).

- [ ] **Step 1: Failing tests** `transformer lead time holds the last sourced value` (as of 2026-11-27 → 128 weeks if Wood Mackenzie is the latest point; band contains 120 and 144) and `opposition before 2025 uses the no-data value with a stated reason`.
- [ ] **Step 2:** `npx vitest run tests/engine/conditions.test.ts` → FAIL.
- [ ] **Step 3:** Add both entries in the `gpuRental` pattern (`historyKind: "series"`, `historySeries` lists the manual ids). For the transformer, the range half-width at h = 0 is the spread of the latest points across sources; say so in `rangeSourceLabel`.
- [ ] **Step 4:** `uv run --project python aidm estimates`, then the test → PASS; `npm test` green.
- [ ] **Step 5: Commit** `conditions: transformer lead time and data-centre opposition`.

### Task 3: Python estimates — demand σ and drift, investor reaction, bust shapes

**Files:**
- Create: `python/aidm/estimates/demand.py`, `python/aidm/estimates/investor.py`, `python/aidm/estimates/busts.py`, `python/aidm/data/prices.py`
- Modify: `python/aidm/estimates/build.py`, `src/engine/estimates.ts` (schema + accessors)
- Test: `python/tests/test_restraint_estimates.py`, `tests/engine/estimates.test.ts`

**Interfaces:**
- Produces in `estimates.json`:
  - `demand[asOf][firm] = {sigma, drift, sigmaSe, driftSe, n, source}` (annualised log units). σ² = (n·s²_firm + 8·s²_lab)/(n + 8) — shrunk toward the lab-revenue series; drift = 4 × mean quarterly log growth of the firm's series over the last 12 quarters known at asOf; series = cloud segment (Meta: total revenue); `source` names the series and n.
  - `investor[asOf][firm] = {beta, se, events, method}` — `method` is `"event study"` (3-day abnormal return around earnings 8-K dates regressed on capex surprise = this quarter's capex growth − mean of the previous 4, last 8 events, market = ^SPX) or `"market-to-book"` fallback (Δlog(publicFloat/bookEquity) on the same surprise) or `"not measured"` (beta 0) when fewer than 4 events.
  - `busts = {telecom: {peakToTrough, slowdownToPeak, series}, shale: {...}, range: {peakToTrough: [lo, hi], slowdownToPeak: [lo, hi]}}`; peakToTrough = 1 − trough/peak of the level; slowdownToPeak = quarters from the peak of year-on-year growth to the level peak.
- TS: `demandEstimate(e, asOf, firm)`, `investorEstimate(e, asOf, firm)`, `bustRanges(e)` in `src/engine/estimates.ts`; each throws `estimate missing: demand|<asOf>|<firm>` etc.
- Dates: `demand`/`investor` keyed at `dict.fromkeys([latest, *(a for a, _ in pairs), *(a for a, _ in EXTRA_GOVERNMENT), *EXTRA_CONDITIONS])`.

- [ ] **Step 1: Failing tests:** `test_demand_sigma_shrinks_toward_lab_series` (synthetic: firm n = 4 → σ closer to lab σ than at n = 40), `test_demand_has_every_pipeline_date` (Review Focus 5), `test_investor_falls_back_with_reason` (no prices → `market-to-book` or `not measured`, never raises), `test_bust_shapes_known_case` (synthetic hump series: peakToTrough 0.5, slowdownToPeak 3), `test_real_busts_in_plausible_range` (telecom peakToTrough between 0.3 and 0.8). TS: `demand estimate missing names the key`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Prices.** `python/aidm/data/prices.py` fetches daily closes from stooq.com (allowed host: `https://stooq.com/q/d/l/?s=msft.us&i=d`, and `^spx`) into `data/raw/prices/`. If stooq refuses or needs a key, ask the owner once with `update_environment` for one price host, else keep the fallback. Earnings dates: 8-K item 2.02 filing dates from SEC submissions (already reachable).
- [ ] **Step 4: Implement** `demand.estimate(series, lab, as_of) -> dict`, `investor.estimate(prices, events, capex, as_of) -> dict`, `busts.shape(points) -> dict`; wire into `build_estimates`; extend `EstimatesSchema` (zod, `investor.method` enum).
- [ ] **Step 5:** `aidm estimates` then tests → PASS; `npm test` green.
- [ ] **Step 6: Commit** `estimates: demand volatility and drift, investor reaction, bust shapes`.

### Task 4: Signals and contestedness in the hyperscaler context

**Files:**
- Create: `src/engine/players/restraint.ts`
- Modify: `src/engine/init.ts` (history memory), `src/engine/layers/clouds.ts` (capacity shares and uncontracted share into memory), `src/engine/players/hyperscalers.ts` (context), `config/engine-params.json`
- Test: `tests/engine/players/restraint.test.ts`

**Interfaces:**
- Memory keys written: `capshare:<id>:<q>` (from `capacityShares`, each quarter), `uncontracted` (Σ lab need left after contracts / Σ need, this quarter), `capexocf:usual:<id>` (8-quarter mean of AI capex / (OCF − non-AI capex) at asOf), `deprload:usual:<id>` and `deprload0:<id>` (depreciation / operating income), `opinc0:<id>`, `depr0:<id>`.
- `restraint.ts` exports:
  - `type Signal = 'capexOcf' | 'deprLoad' | 'powerBacklog' | 'transformer' | 'opposition' | 'idle' | 'investor'`
  - `SIGNALS: readonly Signal[]`, `SIGNAL_LABEL: Record<Signal, string>`
  - `signalValues(s, c, p, id, capex: number): { raw: Record<Signal, number>; scaled: Record<Signal, number>; unmeasured: Signal[] }`
  - `contestedness(s, id, firms: readonly string[]): { value: number; swing: number; uncontracted: number; gap: number }`
- Scaling (all clamped to [0, 1]; parameters are assumptions):
  - capexOcf: r = capex / (core + rent·(1 − cloudOperatingCostRatio)); `0.5·max(0, r − u)/u + max(0, r − 1)`, u = usual ratio.
  - deprLoad: load = (depr0 + ΔAI depreciation of the firm's chip book since start) / max(1, opinc0 + Δrent net − ΔAI depreciation); `(load − usual)/usual`.
  - powerBacklog: MW requested but not energised (as in `power/sites.ts` `waiting`) / energised MW, ÷ `powerBacklogFullShare` (0.5).
  - transformer: (weeks − `transformerCalmWeeks` 52) / (`transformerBustWeeks` 210 − 52).
  - opposition: US$ per quarter / `oppositionFullUsd` (150e9).
  - idle: `stranded:<id>` / capacity, ÷ `idleFullShare` (0.3).
  - investor: −beta / `investorBetaFull` (assumption; set so the most negative measured beta ≈ 1); 0 when `not measured`.
  - Missing input → 0 and the signal listed in `unmeasured` (Review Focus 1).
  - Contestedness = mean of: swing = Σ|share_q − share_{q−4}|/2 ÷ `shareSwingFull` (0.1); uncontracted; gap = 1 − own share / leader share. Shares renormalised over `firms` (active, not defaulted; Review Focus 3).

- [ ] **Step 1: Failing tests:** `capex above the usual cash-flow ratio raises the signal, steeper past 100%` (u = 0.6: r = 0.9 → 0.25; r = 1.2 → 0.7), `missing depreciation history gives 0 and lists the signal as unmeasured`, `contestedness is 0 when shares are frozen, fully contracted and equal`, `contestedness renormalises after a firm defaults` (3 firms, finite, in [0, 1]), `every signal stays in [0, 1] across the 2026Q3 baseline`.
- [ ] **Step 2:** `npx vitest run tests/engine/players/restraint.test.ts` → FAIL.
- [ ] **Step 3: Implement** memory writes and `restraint.ts`; add params with descriptions.
- [ ] **Step 4:** tests → PASS; `npm test` green (no behaviour change yet: nothing reads the signals).
- [ ] **Step 5: Commit** `hyperscalers: warning signals and contestedness`.

### Task 5: The new decision — waiting cost, contested missing-out, caught-out

**Files:**
- Modify: `src/engine/players/hyperscalers.ts`, `config/theories.json`, `config/engine-params.json`, `src/engine/types.ts` (theory ids)
- Test: `tests/engine/players/hyperscalers.test.ts` (create if absent), `tests/engine/review-fixes.test.ts`

**Interfaces:**
- Consumes: `signalValues`, `contestedness` (Task 4); `demandEstimate` (Task 3).
- Produces:
  - `waitingPremium(sigma: number, drift: number, r: number, p): { beta: number; premium: number; floorBinds: boolean; capBinds: boolean }` — β = positive root of ½σ²β(β−1) + (r−δ)β − r = 0 with δ = max(`realOptionsDeltaFloor` 0.02, r − drift); premium = min(`realOptionsPremiumCap` 3, β/(β−1)); r = annual equity cost (`equityRatePerQuarter`·4).
  - Theories `realOptions` and `caughtOut` (enabled true; notes cite Dixit & Pindyck 1994, Grenadier 2002; caught-out: capital cycle, Chancellor 2015).
  - `capexOptions` parts become `{ profit, waiting, behind, caughtOut, financingRisk, tobinsQ, empire, ...caught:<Signal> }`:
    - eff = 1 + (premium − 1)·(1 − contestedness); waiting = −theoryOn('realOptions')·max(0, earned_g − earned_hold)/scale·(1 − 1/eff).
    - behind = −behindPenalty·contestedness·max(0, rivalsAvg − g).
    - caughtOut = −theoryOn('caughtOut')·`caughtOutWeight`·firmScale·Σ w_k·scaled_k(capex_g)·max(0, g); w_k = `caughtOutSignalWeight` params per signal (default 1/7 each); firmScale = `cautionScale<Firm>` (default 1); each `caught:<k>` part is that signal's share.
  - Context gains `contest`, `premium`, `signals` (at hold) for the record.
- Parity: with both new theories off and contestedness forced to 1, utilities equal today's.

- [ ] **Step 1: Failing tests:** `waiting premium matches a hand-solved case` (σ 0.3, r 0.1, drift 0.05 → β ≈ 1.633, premium ≈ 2.58 — recompute exactly in the test from the quadratic), `δ floor and premium cap bind in a boom and say so` (drift 0.5; Review Focus 2), `σ = 0 gives a finite premium`, `full contestedness removes the waiting premium`, `switching both theories off reproduces today's utilities` (Review Focus 4), `caught-out never penalises cutting capex` (parts at −20%, −10%, Hold = 0), `caught-out parts sum to the caught-out total`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Reason text adds, when either new term is non-zero: "waiting is worth ×{premium} ({contestedness}% contested); top warnings: {three largest caught: parts with raw values}". Floor/cap binding appended as "(builder's floor on δ binds)".
- [ ] **Step 4:** tests → PASS. `npm test`: the old I3 test may now pass or fail; leave it until Task 8 replaces it — note the result in the ledger.
- [ ] **Step 5: Commit** `hyperscalers: real-options waiting cost, contested race, caught-out warnings`.

### Task 6: Turn and re-acceleration events, canvas parts, consensus check

**Files:**
- Modify: `src/engine/types.ts` (event kinds `'capex-turn' | 'capex-reaccelerate'`), `src/engine/players/hyperscalers.ts`, `src/app/timeline.ts` (MARKED), `src/app/decision-view.ts`, `scripts/engine/run-baseline.ts` (comparisons), `src/explorer/engine-section.ts`, `src/engine/types.ts` (`BaselineComparisons.capexConsensusGrowth`)
- Test: `tests/engine/players/hyperscalers.test.ts`, `tests/app/decision-view.test.ts` (or existing app test file), `tests/engine-section.test.ts`

**Interfaces:**
- Turn rule, per firm, forecast quarters only: race = behind(top) − behind(hold) magnitude; caution = −(waiting + caughtOut)(top). `capex-turn` = first quarter caution > race; `capex-reaccelerate` = a later quarter with race > caution and chosen growth above the previous quarter's. Memory `turned:<id>` (0/1) carries state. Event text: `"{quarter} {Name}: {top 3 signals with raw values, e.g. 'capex 104% of cash flow; 1.8 GW waiting for power; rivals no longer pulling ahead' (the last when contestedness < 0.3)}"`.
- Decision view: under the payoff table, `partBars(d)` shows profit, waiting, missing-out (`behind`), caught-out for the chosen option, then the `caught:` split, labels from `SIGNAL_LABEL`.
- `capexConsensusGrowth: { year: number; growth: number }[]` from `consensus-capex-growth-cy{2026..2028}`; engine check table "Hyperscaler capex growth, model against consensus" (model = Σ four firms' calendar-year capex growth), plus one line naming the baseline's turn events.

- [ ] **Step 1: Failing tests:** `a firm gets one turn event when caution first wins` (stub parts), `re-acceleration needs higher chosen growth`, `turn events are timeline markers`, `decision view shows the four parts and the signal split`, `engine check shows consensus capex growth and says "none published" when absent`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm run build` succeeds; `npm test` green except old I3 if noted.
- [ ] **Step 5: Commit** `canvas: turn markers, decision parts, consensus capex check`.

### Task 7: Scenario hooks and the bust/re-acceleration tests

**Files:**
- Modify: `src/engine/run.ts` (`EngineInput.scenario?`), `src/engine/players/restraint.ts`, `src/engine/layers/clouds.ts` (or the demand layer where `computeNeedUsd` is built), `scripts/engine/serve.ts` (`bust_path` request), `python/aidm/engine.py`
- Test: `tests/engine/restraint-scenarios.test.ts`

**Interfaces:**
- `interface Scenario { signalFloor?: { value: number; until?: QuarterKey }; demandScale?: { from: QuarterKey; factor: number } }` — test and calibration only; never set by the canvas; documented as such in `run.ts`.
- `bust_path` request: `{ asOf, start }` → `{ quarters: string[], capex: number[] }` (Σ four firms, games mode, `signalFloor: { value: 1 }`, 16 quarters).
- `bustCheck(path, ranges) -> { ok: boolean; peakToTrough: number; slowdownToPeak: number }` in `python/aidm/calibrate/busts.py`: ok when peakToTrough ∈ [lo − 0.1, hi + 0.1] and slowdownToPeak ∈ [lo − 2, hi + 2].

- [ ] **Step 1: Failing tests:** `with every warning at bust level, hyperscaler capex falls` (total capex at quarter 8 < quarter 0), `a firm re-accelerates after a demand surprise` (`signalFloor { value: 1, until: start + 4 }` and `demandScale { from: start + 4, factor: 1.5 }` → some firm has a `capex-reaccelerate` event), pytest `test_bust_check_accepts_a_path_inside_the_ranges` and `rejects_a_path_that_never_falls`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS (if the bust test fails at shipped settings, that is a finding for Task 9, not a reason to loosen the test: record it).
- [ ] **Step 5: Commit** `engine: scenario hooks; bust and re-acceleration tests`.

### Task 8: Plausibility checks replace I3

**Files:**
- Modify: `tests/engine/review-fixes.test.ts` (I3 capex case), `scripts/engine/run-baseline.ts` (turn-timing warning)
- Test: same

**Interfaces:**
- Per firm over the games baseline forecast: share of '+30%' picks < 0.6; share of '−20%' picks < 0.6 (builder's call, tunable after review).
- `engine-baseline.json` gains `warnings: string[]`; "all four firms turned in the same quarter ({q})" when that happens (reported, not a failure).

- [ ] **Step 1:** Replace the I3 capex test with `no hyperscaler sits at +30% in more than 60% of forecast quarters` and `… at −20% …`; add `baseline reports a warning when all firms turn together` (synthetic events).
- [ ] **Step 2:** run → note pass/fail at shipped settings in the ledger (expected to pass with contestedness; if not, Task 9 decides).
- [ ] **Step 3:** Implement the warning; rebuild the baseline (`npm run engine:baseline` or repo equivalent).
- [ ] **Step 4:** `npm test` green, or the only failures are recorded findings for Task 9.
- [ ] **Step 5: Commit** `checks: per-firm plausibility replaces the shared 80% rule`.

### Task 9: Tuning — recency, shrinkage, bust constraint, frozen start, reversed ablation

**Files:**
- Modify: `python/aidm/backtest/scoring.py`, `python/aidm/calibrate/search.py`, `python/aidm/calibrate/ablation.py`, `python/aidm/calibrate/run.py`, `python/aidm/calibrate/abc_run.py`
- Create: `config/engine-params-reference.json` (frozen copy of today's values, after Task 5 params exist)
- Restore: `git stash pop` the held-back refit, keep `refit_on_kept` and `theories_on`, drop its config/build outputs (`git checkout -- config/engine-params.json data/build/`), resolve conflicts in favour of this plan.
- Test: `python/tests/test_calibrate.py`, `python/tests/test_ablation.py` (create if absent)

**Interfaces:**
- `weighted_objective(rows, last="2025Q2", half_life=4) -> float` — each row weighted 0.5^(quarters from origin to `last` / 4); used by calibration and ABC distance only; gate and reports keep `objective`.
- `shrink_penalty(params) -> float` = `shrinkWeight` (assumption, 1.0 point per unit) × Σ_firm ln(cautionScale<Firm>)².
- Calibration rejects a candidate when `bustCheck` fails (one `bust_path` call per candidate).
- `run_ablate`: all-on calibration starts from `engine-params-reference.json`; `CAUTION_THEORIES = {"realOptions", "caughtOut"}` stay on unless switching off improves validation by ≥ `ABLATION_MIN_GAIN` (0.5).
- DECISION_KEYS gain `caughtOutWeight` and `cautionScaleMicrosoft|Alphabet|Amazon|Meta`. The δ floor and premium cap stay fixed assumptions (not calibrated).

- [ ] **Step 1: Failing tests:** `weighted objective halves weight every 4 quarters back`, `shrink penalty is 0 at scale 1 and symmetric in log`, `caution theories are kept unless dropping them gains 0.5`, `all-on calibration starts from the reference values` (two runs, same kept set — stub engine), `a candidate failing the bust check is rejected`, plus the stash's `test_refit_on_kept_theories_starts_from_the_better_start`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `calibration: recency weights, per-firm shrinkage, bust constraint, repeatable theory selection`.

### Task 10: Rerun and report

> **Owner decision 2026-12-19:** run this task only after the data-centre politics step (`docs/superpowers/specs/2026-12-19-data-centre-politics-design.md`) is built, so both share one rerun. Until then the opposition warning sign stays the simple national figure from Task 2.

**Files:**
- Modify (generated): `config/engine-params.json`, `config/engine-param-posterior.json`, `data/build/ablation.json`, `data/build/backtest.json`, `data/build/engine-baseline.json`
- Create: `docs/superpowers/plans/2026-12-19-hyperscaler-restraint-ledger.md`; modify `docs/superpowers/plans/2026-12-05-handoff.md`

- [ ] **Step 1: Before numbers:** save the current `backtest.json` summary (fit, validation, 2026, per target, games vs rules) to the ledger.
- [ ] **Step 2:** `npm run engine:ablate` (calibrate → ablate → refit on kept). Run it twice; the kept theory set must match (repeatability check).
- [ ] **Step 3:** `npm run engine:abc`; then, on 20 weighted particles, count how often each theory would be kept (report only).
- [ ] **Step 4: Checks:** gate (five benchmarks, held-out 2026), Task 8 plausibility, Task 7 bust and re-acceleration tests, the turn quarter and top signals per firm, model vs consensus capex growth 2026–2028 with the explanation.
- [ ] **Step 5:** `npm test` and `npm run build` green. If the gate fails, stop and report to the owner with numbers; do not loosen checks.
- [ ] **Step 6:** Ledger: before/after table, what bound (floors, caps, rejections), deviations from the spec, "only a self-review was done". Update the handoff.
- [ ] **Step 7: Commit and push** `restraint: recalibrated, before/after in the ledger`; `git push -u origin claude/gifted-knuth-kutpla`.

---

## Self-review

- **Spec coverage:** §5.1 unchanged profit (Task 5 keeps it); §5.2 β, floor, cap, contestedness shrink (Tasks 3, 5); §5.3 contestedness inputs (Task 4); §5.4 all seven signals, per-firm shrinkage, growth-only penalty (Tasks 4, 5, 9); §5.5 turn and re-acceleration (Tasks 6, 7); §6 gate, recency, busts, plausibility, consensus, shrinkage, frozen start, reversed ablation, rerun (Tasks 7–10); §7 data 1–6 (Tasks 1–3); §8 canvas (Task 6); §9 constraints (Global Constraints).
- **Builder's calls made here** (owner can veto): signal scalings and full-scale values in Task 4; equal-weight contestedness; δ floor 0.02 and premium cap 3; bust tolerance ±0.1 and ±2 quarters; shrink weight 1.0; firm series for σ (cloud segments, Meta total revenue, shrunk toward lab revenue with 8 pseudo-quarters); stooq.com for prices (already allowed), with the market-to-book fallback.
- **Type consistency:** `Signal`, `signalValues`, `contestedness`, `waitingPremium`, `Scenario`, `bustCheck`, `weighted_objective`, `shrink_penalty`, theory ids `realOptions`/`caughtOut`, event kinds `capex-turn`/`capex-reaccelerate`, params `cautionScale<Firm>` are used with the same names throughout.
- **Known risk:** Task 7's bust test may fail before Task 9 calibrates the caution weights; that is recorded, not loosened.

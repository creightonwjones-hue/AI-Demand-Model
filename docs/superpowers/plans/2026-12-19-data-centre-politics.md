# Data-centre politics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (owner: inline, no subagents, self-review only). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Congress and each data-centre state choose a data-centre policy each quarter, each project faces a local chance of block or delay, and those policies move where and how fast the hyperscalers build, shown with reasons on the canvas.

**Architecture:** Python loads the political data (control, positions, bills, polls, Data Center Watch, state load shares, prices, water) into `data/build/politics.json` and derives state shares and the local base rate into `estimates.json`. TypeScript adds a `politics` state, state and Congress players modelled on the export-control government, a `state` on every site, and the effects (cost per MW, pause, local block/delay). The restraint "opposition" signal is replaced by the share of a firm's planned MW exposed to these.

**Tech Stack:** TypeScript (Vitest, zod), Python 3 via uv (`aidm`, pytest), JSON configs.

**Spec:** `docs/superpowers/specs/2026-12-19-data-centre-politics-design.md` (and, for the opposition signal it replaces, `2026-12-19-hyperscaler-restraint-design.md`).

**Order:** start after restraint plan Tasks 1–9 are done. Restraint Task 10 (the one rerun) runs after Task 9 of this plan.

## Global Constraints

- Python owns statistics; the engine never estimates; a missing estimate stops the run with "estimate missing" naming the key.
- Only the model decides; no policy set by date; a party win sets a lean, never a choice. One path deterministic.
- Every judgment weight is a labelled assumption in `config/engine-params.json` (`"source": "assumption (politics design §…)"`, `min`/`max`), shown on the canvas as an assumption.
- Data rows carry source URL, title, `as_known_at`, retrieved, status (`primary`, `primary-company`, `secondary`).
- Policies take effect the quarter after they are chosen. Party control after future elections is held at today's control and shown as a condition.
- The President is not a player: a fixed pro-data-centre lean through the term ending 2029Q1, held after.
- Commits end with the two attribution lines; no model identifier in repo artifacts; push to `claude/gifted-knuth-kutpla` only. `npm test` green before each commit.

## Review Focus

1. A site whose state is unknown (`us-other`, rest of world) — gets federal rules and the national local chance only, never a state's; no crash. Test in Task 3.
2. A run starting before 2025 (backtest origins) — no new player acts on data it could not know; policies stay "nothing" unless history recorded one; backtest numbers unchanged by this step except through recorded history. Test in Task 4.
3. A vetoed Congress choice — never takes effect; the record says "vetoed". Test in Task 5.
4. Every state pausing at once — hyperscaler requests fall back to unrestricted states and then wait, never vanish silently; the flow is accounted for. Test in Task 6.
5. Politics theories all switched off — results identical to the restraint-only baseline (parity). Test in Task 7.

---

### Task 1: Political data

**Files:**
- Create: `data/manual/politics.csv`, `python/aidm/data/politics.py`
- Modify: `python/aidm/data/schema.py` (politics row shape), `python/aidm/cli.py` (`data` writes `data/build/politics.json`), `data/manual/sites.csv` (`state` column), `data/manual/series.csv` (numeric series)
- Test: `python/tests/test_politics_data.py`

**Interfaces:**
- `politics.csv` columns: `jurisdiction` (`us` or two-letter state), `kind` (`control` | `position` | `policy` | `bill`), `date`, `value`, `detail`, `as_known_at`, `source_url`, `source_title`, `retrieved`, `status`.
  - `control`: value `D`/`R`/`split` for `governor`, `upper`, `lower`, `president` (detail names which), with seats in detail for Congress (`senate 54-44`, `house 228-…`).
  - `position`: governor (or governor-elect) stance, −1 (pro) … +1 (restrict), detail quotes the promise.
  - `policy`: an enacted state or federal policy (`conditions`, `pause`, `loosen`, `grid-cost`, `permitting`, `preempt`) with start date.
  - `bill`: federal bill, chamber, vote (e.g. `house 249-176`), status as of the date.
- `politics.json`: `{ rows: [...], states: [two-letter ids with model capacity] }`.
- Numeric series in `series.csv`: `dc-poll-support-us`, `dc-poll-support-<st>` (share opposing new local data centres), `dcw-blocked-usd-<st>|us`, `dcw-blocked-count-<st>|us`, `dc-load-share-<st>` (state share of US data-centre load, LBNL/EIA), `elec-price-<st>` (EIA average retail price), `water-stress-<st>` (sourced index, 0–5 scale as published).

- [ ] **Step 1: Failing tests:** `test_politics_rows_are_sourced`, `test_2026_results_recorded` (governor control `D` for TX, OH, GA, WI from 2027-01; Congress `D` in both chambers from 2027-01-03; president `R`), `test_every_model_state_has_load_share_and_price`, `test_named_sites_have_state_or_unknown` (`state` is two letters or empty).
- [ ] **Step 2:** `uv run --project python pytest python/tests/test_politics_data.py -v` → FAIL.
- [ ] **Step 3: Gather and enter data** with WebSearch and allowed hosts (congress.gov, eia.gov, eta-publications.lbl.gov): 2026 results (AP/official), governors-elect positions (campaign statements; Data Center Watch; Alston & Bird), state bills and tax-break changes 2024–2026 (NCSL or legislature sites), federal bills and votes, polls, Data Center Watch counts by state, LBNL/EIA load shares, EIA prices, a water-stress index (WRI Aqueduct or equivalent). State list = states with ≥ 1% of US data-centre load or a named site. Record every source and every judgment (position scores) in the ledger.
- [ ] **Step 4: Implement** loader + schema checks; `npm run data` writes `politics.json`.
- [ ] **Step 5:** tests → PASS; `npm test` green.
- [ ] **Step 6: Commit** `data: election results, data-centre positions, bills, polls, state load shares`.

### Task 2: Estimates — state shares per power region, local base rate

**Files:**
- Create: `python/aidm/estimates/politics.py`
- Modify: `python/aidm/estimates/build.py`, `src/engine/estimates.ts`
- Test: `python/tests/test_politics_estimates.py`, `tests/engine/estimates.test.ts`

**Interfaces:**
- `estimates.json.politics[asOf] = { stateShares: { [region]: { [state]: share } }, localRisk: { blockPerQuarter, delayPerQuarter, delayQuarters, n, method } }`.
  - stateShares: each US power region's load split over its states by `dc-load-share-<st>` (region–state membership in a new `config/region-states.json`, sourced from NERC area maps); shares sum to 1 per region; `us-other` = national shares.
  - localRisk: Data Center Watch blocked/delayed US$ over the last 4 known quarters ÷ US data-centre capex over the same quarters (capex from SEC four + named sites); split into block vs delay by DCW counts where given, else 50/50 (assumption, stated in `method`).
- TS: `politicsEstimate(e, asOf)` throws `estimate missing: politics|<asOf>`.
- Dates: same set as restraint Task 3 (`demand`).

- [ ] **Step 1: Failing tests:** `test_state_shares_sum_to_one_per_region`, `test_local_risk_before_dcw_data_is_zero_with_reason` (as of 2023-03-31 → 0, method says "no Data Center Watch data yet"), `test_local_risk_known_case` (synthetic: $10B blocked, $1,000B capex → 0.01 total).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** `politics.estimate(politics, series, as_of) -> dict`; wire into build; zod schema.
- [ ] **Step 4:** `aidm estimates`, tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `estimates: state shares per power region, local block and delay rates`.

### Task 3: Sites get a state; politics state in the engine

**Files:**
- Create: `src/engine/politics/state.ts`
- Modify: `src/engine/power/sites.ts` (`SiteState.state?: string`; `powerStep` splits requests), `src/engine/init.ts` (init `s.politics`), `src/engine/types.ts`
- Test: `tests/engine/politics-state.test.ts`

**Interfaces:**
- `type Policy = 'nothing' | 'conditions' | 'pause' | 'loosen'` (states); `type FederalPolicy = 'nothing' | 'grid-cost' | 'permitting' | 'pause' | 'preempt'`.
- `interface PoliticsState { states: Record<string, { policy: Policy; since: QuarterKey; pending?: Policy }>; federal: { policy: FederalPolicy; since: QuarterKey; pending?: FederalPolicy }; lastDecision: Record<string, Policy | FederalPolicy> }` on `EngineState.politics`.
- `initPolitics(view: AsOfData, start: QuarterKey): PoliticsState` — enacted `policy` rows known at as-of set each jurisdiction's starting policy; else `nothing`.
- `policyCost(s, st: string, p): number` — the state's effective cost share for request placement: conditions `politicsConditionsCostShare` (assumption 0.1), pause 1, loosen −`politicsLoosenCostShare` (0.05), nothing 0; plus federal grid-cost `politicsGridCostShare` (0.05) everywhere.
- `powerStep`: a request of `short` MW in `region` is split into one site per state with MW ∝ `stateShares[region][st] × max(0, 1 − policyCost)`; shares renormalised; states in pause get none; if every state in the region is paused, the request goes to the firm's next region by headroom, else waits with `stuckMw` (Review Focus 4). Site id `${c}${REQUEST_TAG}${q}:${st}`.
- Named sites keep their `state` from `sites.csv`; empty → `state` undefined (Review Focus 1).

- [ ] **Step 1: Failing tests:** `requests split across a region's states by load share`, `a paused state gets no new request MW`, `all states paused moves the request to another region or leaves it stuck, MW conserved`, `a site with no state is never hit by a state policy`, `starting policies come from enacted rows known at the as-of date`.
- [ ] **Step 2:** `npx vitest run tests/engine/politics-state.test.ts` → FAIL.
- [ ] **Step 3: Implement.** With every policy `nothing` and no federal rule, total MW per region and energising dates equal today's (parity check in the test).
- [ ] **Step 4:** tests → PASS; `npm test` green (baseline numbers unchanged: assert in the test that total energised MW per firm per quarter matches the pre-change baseline).
- [ ] **Step 5: Commit** `power: sites carry a state; requests follow state policy`.

### Task 4: State players

**Files:**
- Create: `src/engine/politics/states.ts`
- Modify: `config/theories.json`, `config/engine-params.json`, `src/engine/decide.ts` (call order: after government, before hyperscalers), `src/engine/types.ts` (theory ids)
- Test: `tests/engine/politics-states.test.ts`

**Interfaces:**
- Theories (switchable, enabled true, notes cite the spec §6 sources): `voterPressure`, `interestGroups`, `stateCompetition`, `policyDiffusion`, `vetoPlayers`. Party lean is always on (not a theory: the starting point).
- `stateOptions(s, c, p, th, st): Option[]` over `['nothing', 'conditions', 'pause', 'loosen']`, utility = Σ parts:
  - `lean` = `politicsPartyLean` × partyScore × restrictiveness(option); partyScore = mean over governor/upper/lower of (+1 D, −1 R, 0 split) blended 50/50 with the governor's `position`; restrictiveness: nothing 0, conditions 0.5, pause 1, loosen −0.5.
  - `voters` = `voterPressure` weight × (poll opposition − 0.5 + local block share in the state) × restrictiveness.
  - `jobs` = −`interestGroups` weight × (state's data-centre capex share of US) × restrictiveness.
  - `competition` = −`stateCompetition` weight × (MW the state would lose to neighbours under this option ÷ its pipeline) — computed from Task 3's placement with the option applied.
  - `diffusion` = `policyDiffusion` weight × (share of the state's region peers with the same option).
  - `statusQuo` = `vetoPlayers` weight × (1 + split-control indicator) × [option = current policy].
  - Before the state's first `position` or `control` row known at as-of, only `nothing` is offered (Review Focus 2).
- `decideStates(s, c, p, th): DecisionRecord[]` — quantal choice with `lambdaPolitics` (assumption); chosen option stored as `pending`, applied next quarter (Global Constraints); record `playerId: 'state-<st>'`, `question: 'Data-centre policy this quarter?'`, reason names the two largest parts.
- New governments seat on their recorded control dates (e.g. 2027-01 for the 2026 winners).

- [ ] **Step 1: Failing tests:** `a Democratic trifecta with a restrict pledge leans to conditions or pause but is not certain to pause` (TX 2027Q2: P(pause) < 0.9, P(nothing) + P(loosen) < 0.5 at defaults), `split control favours keeping the current policy`, `states copy neighbours when diffusion is on`, `a run from 2024Q2 offers only "nothing" to states with no recorded position`, `choices take effect the next quarter`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Params: `politicsPartyLean`, `politicsVoterWeight`, `politicsJobsWeight`, `politicsCompetitionWeight`, `politicsDiffusionWeight`, `politicsStatusQuoWeight`, `lambdaPolitics` — each an assumption with min/max.
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `politics: state players`.

### Task 5: Congress

**Files:**
- Create: `src/engine/politics/congress.ts`
- Modify: `src/engine/decide.ts`, `config/engine-params.json`
- Test: `tests/engine/politics-congress.test.ts`

**Interfaces:**
- `congressOptions(s, c, p, th): Option[]` over `['nothing', 'grid-cost', 'permitting', 'pause', 'preempt']`; parts `lean` (majority party × restrictiveness: grid-cost 0.4, permitting −0.2, pause 1, preempt −1, nothing 0), `voters` (national poll), `jobs` (national data-centre capex share of GDP proxy), `statusQuo` (veto players), `vetoRisk`.
- `vetoChance(option, s, p): number` = President lean (`politicsPresidentLean`, assumption, pro = +1) × restrictiveness clamped to [0, 1], set to 0 when both chambers hold ≥ 2/3 for the majority party. Expected payoff of an option = (1 − veto) × its utility; on the One path the choice is enacted when veto < 0.5, else recorded as "vetoed" and policy unchanged (Review Focus 3).
- `decideCongress(s, c, p, th): DecisionRecord[]`, `playerId: 'us-congress'`, from the start quarter with control as known at as-of (sitting Congress before 2027-01-03).

- [ ] **Step 1: Failing tests:** `a vetoed choice never takes effect and the reason says "vetoed"`, `grid-cost is preferred over a national pause under a Democratic Congress and a pro-data-centre President` (P(grid-cost) > P(pause)), `a two-thirds majority removes the veto chance`, `before 2027 the sitting Congress decides`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `politics: Congress with the presidential veto`.

### Task 6: Effects on building and the local chance

**Files:**
- Create: `src/engine/politics/effects.ts`
- Modify: `src/engine/power/sites.ts`, `src/engine/players/hyperscalers.ts` (profit), `src/engine/types.ts` (event kinds `'policy-change' | 'local-block' | 'local-delay'`), `config/engine-params.json`
- Test: `tests/engine/politics-effects.test.ts`

**Interfaces:**
- `siteCostPerMw(s, site, p): number` (US$/MW-quarter): conditions `politicsConditionsUsdPerMw`, federal grid-cost `politicsGridCostUsdPerMw` (sourced where possible: utility large-load tariffs; else assumption), loosen −`politicsTaxBreakUsdPerMw`. Hyperscaler `capexOptions` profit subtracts H × Σ over the firm's planned new MW × cost, in capex units.
- Pause: sites in the state with `energisedQuarter` after the pause start and not yet energised are held (energisedQuarter pushed one quarter per paused quarter).
- `localStep(s, p, est)`: each not-yet-energised site in a known state, each quarter: block share = blockPerQuarter × stateMultiplier, delay share = delayPerQuarter × stateMultiplier, stateMultiplier = (1 + `politicsLocalDensity` × state MW ÷ state load share) × (1 + `politicsLocalPrice` × price rise yoy) × (1 + `politicsLocalWater` × water stress/5) × (policy: conditions 0.7, pause 0, else 1). One path: expected MW removed (block) and expected MW-weighted delay applied; events `local-block`/`local-delay` when ≥ 1 MW. 2,000-run view: if the Monte Carlo passes a per-path RNG, draw per site instead; if none exists, keep expected values and say so in the ledger.
- `exposure(s, id): number` — share of the firm's not-yet-energised MW in paused states, plus conditions-state MW × 0.5, plus local block+delay share — clamped [0, 1]; exported for Task 7.

- [ ] **Step 1: Failing tests:** `conditions raise the cost of building in that state only`, `a pause holds unenergised sites in that state`, `local risk is zero in a paused state and higher where density is high`, `blocked MW are removed and accounted for (energised + stuck + blocked = requested)`, `policy changes appear as timeline events`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Add `policy-change`, `local-block` to the timeline's MARKED set.
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `politics: costs, pauses and local blocks move building`.

### Task 7: Replace the restraint opposition signal; parity

**Files:**
- Modify: `src/engine/players/restraint.ts` (`opposition` signal), `config/engine-params.json` (remove `oppositionFullUsd`), `config/conditions.json` (keep `dcOppositionUsd` as a shown history; label it "used to set the local chance, not a decision input")
- Test: `tests/engine/players/restraint.test.ts`, `tests/engine/politics-parity.test.ts`

**Interfaces:**
- `signalValues(...).raw.opposition` = `exposure(s, id)` (Task 6); scaled = raw (already 0–1); label "share of planned power facing pauses, conditions or local opposition".

- [ ] **Step 1: Failing tests:** `the opposition signal is the firm's exposure`, `with all politics theories off, no recorded policy and local risk zero, the baseline equals the restraint-only baseline` (snapshot of capex per firm per quarter from before this step, saved in Task 3), `a Texas pause raises the exposure of firms building in Texas only`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit** `restraint: opposition signal comes from the politics step`.

### Task 8: Canvas

**Files:**
- Modify: `src/app/decision-view.ts`, `src/app/scene.ts` (site hover), `src/app/timeline.ts`, conditions panel file (where conditions are listed in `src/app/main.ts`), `config/canvas-layout.json` (Congress and state players)
- Test: existing app tests (`tests/app/*.test.ts`) — add cases

**Interfaces:**
- Decision view for `state-<st>` and `us-congress`: option bars with chance, the parts (lean, voters, jobs, competition, neighbours, status quo, veto risk) and "assumption" tags on judgment weights.
- Site hover: "{State} {policy} since {quarter}: {reason}" and local block/delay chance this quarter.
- Conditions panel: "Party control after future elections: held at today's" with the source rows.
- Engine check: one line "State and federal data-centre politics barely existed before 2025; the backtest cannot test this part."

- [ ] **Step 1: Failing tests:** `state decision shows its parts and assumption tags`, `site hover names the state policy`, `engine check carries the politics caveat`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm run build` succeeds; `npm test` green.
- [ ] **Step 5: Commit** `canvas: government players, site policies, politics caveat`.

### Task 9: Checks and tuning hooks

**Files:**
- Modify: `tests/engine/review-fixes.test.ts` (or a new `tests/engine/politics-checks.test.ts`), `python/aidm/calibrate/run.py` (ablation list), `python/aidm/calibrate/ablation.py`
- Test: same

**Interfaces:**
- Baseline checks (reported warnings, not failures, in `engine-baseline.json.warnings`): "no state ever changes policy" and "every restricting-pledge state pauses within 2 quarters of seating" (both signs the settings are degenerate).
- Hard checks: no state pauses before its government is seated; MW conservation (Task 6); parity (Task 7).
- Ablation: the five politics theories go through the usual test (kept only if they improve validation by ≥ 0.5), but because validation predates 2025 they are reported as "not testable on history" and kept on by default (same reasoning as the restraint caution theories; owner can overrule). Politics weights are not calibrated against the backtest; the ABC run samples them within their assumption ranges for the 2,000-run view.

- [ ] **Step 1: Failing tests** for the two hard checks and the warnings.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** tests → PASS; `npm test` green.
- [ ] **Step 5: Commit and push** `politics: checks; theories reported as not testable on history`.

Then run restraint plan Task 10 (calibrate → ablate → refit, ABC, before/after) covering both steps; its ledger also reports, per state, the chosen policy path and top reasons, and Congress's choices.

---

## Self-review

- **Spec coverage:** §5.1 Congress with veto (Task 5); §5.2 states with control, positions, inputs (Tasks 1, 4); §5.3 local chance (Tasks 2, 6); §6 five theories + party lean (Task 4, 5); §7 sites get a state, conditions, pause, federal, local, restraint link (Tasks 3, 6, 7); §8 data 1–8 (Task 1, 2); §9 canvas (Task 8); §10 constraints and the backtest caveat (Global Constraints, Tasks 8, 9); §12 calls: President fixed, preempt option, loosen, next-quarter effect (Global Constraints, Tasks 3–5).
- **Builder's calls made here** (owner can veto): cost shares 0.1 / 0.05 / 0.05 for placement; restrictiveness scores; partyScore 50/50 with the governor's pledge; one-path veto rule (enacted when veto chance < 0.5); local multipliers; block/delay 50/50 split without DCW detail; politics theories kept on by default because history cannot test them; state list rule (≥ 1% of load or a named site).
- **Type consistency:** `Policy`, `FederalPolicy`, `PoliticsState`, `initPolitics`, `policyCost`, `stateOptions`, `decideStates`, `congressOptions`, `vetoChance`, `decideCongress`, `siteCostPerMw`, `localStep`, `exposure`, `politicsEstimate` are used with the same names throughout; `exposure` feeds restraint's `signalValues` (restraint Task 4).
- **Known risk:** placement by state needs region–state membership; `us-other` sites (several large named sites) get national shares, so state policies reach them only through new requests — stated in the ledger.

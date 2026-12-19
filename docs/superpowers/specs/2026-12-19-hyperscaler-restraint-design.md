# Hyperscaler restraint — from race to caution, worked out by the model (design)

Date: 2026-12-19. Owner decisions from the brainstorm of 2026-12-07 to 2026-12-19. Supersedes the fixed "penalty for
falling behind rivals" in the capex race (main design §8.4, `src/engine/players/hyperscalers.ts`) and finishes what main
design §8.4 asked for: "preemption game in the boom, flipping to a war of attrition in a bust".

## 1. Why

The Step P upgrade 5 refit fitted the decision settings on the shipped theories and cut the 2026 held-out error from
15.5% to 11.6%, but it pushed `behindPenalty` from 0.5 to 1.18, so the four hyperscalers chose +30% capex growth in 82%
of forecast quarters (check I3 says under 80%). The 2023–2025 data only shows a race; fitting on it teaches the model
"race forever". The owner's view: hyperscalers still invest heavily but are now trying not to over-build and get caught
out; the theory must be less rigid. Research the owner brought (Perez's installation → deployment turning point; the
"existential prisoner's dilemma" of 2023–25 turning into margin protection; capex crossing 100% of operating cash flow;
grid, transformer and permitting limits; faster GPU depreciation) names drivers the decision does not see today.

The fix is less new theory than **wiring the model's existing brakes into the capex decision** and adding the missing
ones, with a proper "build now or wait" calculation at its core.

## 2. Decided by the owner

- **The model works out the turn** from what it tracks; no date or switch set by the user. **The canvas shows why.**
- **Each company on its own clock:** shared market signals push all four the same way; each company's own cash flow,
  power position, investor reaction and race position decide when it turns.
- **Consensus is a check, not a target:** Wall Street's capex path is shown next to the model's; the model must produce
  a clear slowdown on its own and say why where it differs. Settings are never tuned to match consensus.
- **A company may speed back up** after turning cautious if demand keeps surprising upward (proposed, not objected to).
- **Scope:** the four cash-funded hyperscalers (Microsoft, Alphabet, Amazon, Meta). Oracle, CoreWeave, Nebius and
  Lambda keep their lender-driven decision; Step B gives them the same warning signals.
- **Approach: the hybrid** (§4) — a real-options "build now or wait" core computed properly, plus the "caught out"
  warning signs.

## 3. Goals, non-goals, anti-goals

Goals
- Per company and quarter, a capex decision that weighs: profit; the value of waiting; fear of missing out; fear of
  getting caught out — each visible on the canvas with the signals behind it.
- A per-company "turned" marker: the quarter caution first outweighs the race, with its top signals.
- Two new sourced conditions (transformer lead time, data-centre opposition) and new decision inputs from data the
  build already has (operating cash flow, depreciation, Step A power backlog).
- Tuning that cannot learn "race forever" from one boom: recent quarters weighted more, past busts constrain the
  caution side, plausibility checks, per-company settings pulled toward a shared average.
- The gate still applies (five benchmarks, held-out 2026).

Non-goals
- Oracle and neoclouds (Step B). Startups (Step D). A full four-player real-options game solved exactly (a later
  upgrade if the hybrid's simplifications prove to be the weak spot).
- Forecasting transformer lead times or permitting from first principles: they are conditions with sourced histories
  and ranges the user can drag.

Anti-goals (failure even if it "works")
- A turn hard-coded by date, or settings tuned until the path matches consensus.
- All four companies turning in the same quarter for the same reason by construction.
- Any company pinned at the top (+30%) or bottom (−20%) option in nearly every forecast quarter.
- Caution that cannot be undone: a company that never re-accelerates whatever demand does.
- Unlabelled assumptions: every signal weight that is judgment rather than fitted is shown as an assumption.

## 4. The approach (hybrid)

Considered (brainstorm 2026-12-19):
- **A. Two fears added to today's decision** — easy to explain, reuses the code; weights partly judgment.
- **B. Full real-options game** (Dixit–Pindyck, Grenadier) — most rigorous; heavy to solve for four asymmetric firms,
  silent on investor punishment, cash-flow walls and permits, hard to show on the canvas, sensitive to a poorly measured
  demand volatility.
- **C. Two behaviour modes per company** (regime switching) — neat odds to display; the "disciplined" mode would be
  learned almost entirely from telecom and shale.
- **Chosen: hybrid of A and B.** B's core where it is strong (irreversibility, uncertainty, preemption), A's warning
  signs where B is silent.

## 5. The decision, per company and quarter

The six capex options stay (−20% … +30%) and so does damped quantal best response to rivals. Each option's utility
(in units of the firm's last-quarter AI capex, as today) becomes:

**utility = profit − waiting cost + missing-out − caught-out (+ the kept theory terms: pecking order financing, Tobin's Q)**

5.1 **Profit** — unchanged (rent up to the firm's own forecast of need, diminishing beyond it; depreciation; financing
by pecking order).

5.2 **Value of waiting (real options).** Building is irreversible; when demand is uncertain, committing now forgoes
the option to learn first. Dixit–Pindyck: build only when the value of new capacity exceeds its cost by the factor
β/(β−1), where β is the positive root of ½σ²β(β−1) + (r−δ)β − r = 0 (σ demand volatility, δ the shortfall of
expected demand growth below r, r the firm's cost of capital). Preemption (Grenadier 2002): rivals contesting the
same customers erode the value of waiting — with more effective contestants the trigger approaches the plain
build-if-profitable rule. In the model:
- σ and the drift of the firm's AI demand are **estimated in Python** (per as-of date, from the firm's AI-related
  revenue and the lab revenue the model already loads), written to `estimates.json` with their uncertainty.
- Each option's **waiting cost** = the profit of the capacity added beyond holding, times (1 − 1/premium), where the
  premium is β/(β−1) shrunk toward 1 by contestedness (5.3). Computed in the engine (simulation behaviour).
- **Builder's call:** when expected demand growth reaches the cost of capital (δ ≤ 0, common in a boom) the formula has
  no finite trigger; δ is floored at a small positive value and the premium capped, both labelled assumptions in
  `config/engine-params.json` and reported when they bind.

5.3 **Fear of missing out.** Today's fixed `behindPenalty × max(0, rivals' growth − own)` becomes
`behindPenalty × contestedness × max(0, rivals' growth − own)`. **Contestedness** (0–1, per firm) says how much of the
market is still up for grabs:
- how fast capacity shares among the four moved over the last 4 quarters (big share swings = contested);
- the share of the labs' expected compute need not yet under contract (from the deal database and labs layer);
- how far the firm trails the leader in capacity.
The same contestedness shrinks the waiting premium (5.2), so one signal moves both: early on, rivals racing makes
waiting costly and falling behind painful; once positions settle, both fade.

5.4 **Fear of getting caught out** — a weighted sum of warning signs, each scaled 0–1 and shown separately:
| Signal | Source |
|---|---|
| Capex against operating cash flow (above the firm's own usual ratio; steeper past 100%) | SEC filings (have); model's cash flow in forecast |
| Depreciation load: depreciation / operating income, rising with past capex | SEC filings (have) and the model's GPU book |
| Power backlog: MW bought but waiting for the grid, as a share of the fleet (Step A) | engine (have) |
| Transformer lead time (new condition) | NERC; Wood Mackenzie via trade press (secondary, flagged) |
| Local opposition: blocked or delayed projects (new condition) | Data Center Watch quarterly counts (from 2025) |
| Idle capacity: capacity beyond rented demand | engine (have) |
| Investor reaction to capex news (per firm, time-varying) | event study on daily stock prices (§7); fallback below |
Weights: a shared weight per signal, with per-firm adjustments pulled toward it (§6). The penalty applies to growth
above holding (cutting capex is never penalised by these signals).

5.5 **The turn and re-acceleration.** No switch: caution wins when waiting cost + caught-out exceeds missing-out for
the top options. If demand surprises upward (rent beats the firm's forecast), the firm's expectations rise, profit of
building rises and contestedness can rise again, so it can speed back up.

## 6. Tuning and checks

- **Gate unchanged** (games mode must beat all five benchmarks on the scored targets; held-out 2026).
- **Recent quarters count more** in the fit objective. **Builder's call:** weight halves every 4 quarters back from the
  last fit quarter.
- **Past busts constrain the caution side.** From FRED: US investment in communications equipment (telecom,
  1996–2004) and in oil and gas mining structures/equipment (shale, 2012–2017). From each: peak-to-trough decline and
  quarters from the first slowdown to the peak. A scenario test pushes the warning signals to bust levels; the
  hyperscalers' capex path must slow and fall within those ranges. Weights that fail are rejected in calibration.
- **Plausibility checks (Vitest on the baseline):** no firm at +30% in more than 60% of forecast quarters (replaces I3's
  shared 80% rule; **builder's call**, tunable after review); no firm at −20% in more than 60%; firms do not all turn in
  the same quarter in the baseline (not a hard rule — a reported warning); a company can re-accelerate (scenario test
  with a demand surprise).
- **Consensus check (shown, not fitted):** sourced Wall Street capex consensus growth for 2026–2028 shown next to the
  model's path; the canvas explains a gap by the top signals.
- **Per-company settings pulled toward a shared average:** the fit objective adds a penalty on each firm's deviation
  from the shared weight (shrinkage); the ABC posterior (Step P upgrade 5) gives the ranges Step C will draw from.
- **Theory selection made repeatable (builder's call):** the "all theories on" calibration starts from fixed reference
  values (a frozen copy of today's settings), so rerunning `engine:ablate` gives the same kept theories; the ledger
  reports how often each theory would be kept across ABC particles.
- **Caution theories are not dropped for lack of a bust (builder's call):** the new terms (value of waiting, caught out)
  stay on unless switching them off *improves* validation by at least 0.5 points — the reverse of the usual test,
  because 2023–25 cannot show their benefit.
- **The held-back refit is superseded:** after this build, run calibration → ablation → refit once and recheck the gate
  and the plausibility checks; report before/after.

## 7. Data to add (each with source, date known and status)

1. **Transformer lead time** (weeks; condition, hold-last with sourced points): NERC 2024 (~120 weeks; largest units up
   to ~210), Wood Mackenzie Q2 2025 (~128 weeks power transformers, ~144 generator step-up) via trade press — flagged
   secondary until the primary is reached. Range: spread across sources.
2. **Data-centre opposition** (US$ of projects blocked or delayed per quarter; condition): Data Center Watch reports
   (~$64B 2023–early 2025 total; ~$98B Q2 2025; ~$130B Q1 2026; ~$68B Q2 2026) — counts projects where opposition "played
   a role".
3. **Depreciation** per hyperscaler (SEC XBRL, already reachable).
4. **Past busts** (FRED series; IDs chosen when building).
5. **Daily stock prices** for the four firms and capex-guidance dates (earnings 8-K dates from SEC). **No stock-price
   site is allowed in this environment today;** the builder asks the owner to allow one source when this step is built.
   **Fallback if not allowed:** investor reaction = the quarterly change in the firm's market value / book equity around
   its capex guidance changes (coarser, from data already loaded).
6. **Consensus capex growth 2026–2028** (sourced reports; the owner's research cites JPMorgan, DoubleLine, TMT Finance —
   to verify against the originals).

## 8. Canvas

- Each hyperscaler's capex decision (existing payoff table) shows the parts per option: profit, waiting cost,
  missing-out, caught-out, and caught-out split by signal.
- A **"turned" marker** per company on its capex line: the first forecast quarter caution outweighs the race, hover
  text naming the top three signals with values (e.g. "2027Q2 Microsoft: capex 104% of cash flow; 1.8 GW waiting for
  power; rivals no longer pulling ahead"). A later re-acceleration gets its own marker.
- The two new conditions appear in the conditions panel like the others (history, range with source, draggable).
- Consensus capex next to the model's in the engine check.

## 9. Constraints

- Python owns all statistics (σ and drift, event study, bust shapes, calibration); TypeScript owns behaviour (the
  decision, the waiting premium from the estimates, the canvas). The engine never estimates; missing estimates stop the
  run with "estimate missing".
- One path stays deterministic; only the model decides; no forced outcomes; accuracy before speed; runs locally.
- Every unsourced weight or threshold is a labelled assumption in `config/engine-params.json`.
- Work inline, self-review only (owner: save usage).

## 10. Left to the builder

- Exact scaling of each warning signal to 0–1 and of contestedness; the closed-form details of the waiting cost.
- Which revenue lines feed σ and drift per firm (within "AI-related revenue and lab revenue").
- FRED series IDs for the busts and how the bust ranges become calibration constraints.
- Module layout, test set, and how the decision record stores the new parts.
- Order of work (suggested: data and estimates → decision terms → canvas → tuning → checks and rerun).

# Data-centre politics: towns, states and Congress, decided by the model (design)

Date: 2026-12-19. Owner decisions from the brainstorm of 2026-12-19. Follows the hyperscaler restraint design
(`2026-12-19-hyperscaler-restraint-design.md`) and replaces its simple "data-centre opposition" warning sign.

## 1. Why

The restraint plan treats opposition as one national number (US$ of projects blocked or delayed per quarter, Data
Center Watch), held flat into the future. Opposition actually works at three levels — towns and counties, states
(governor and legislature), Congress — and the 2026 election moved two of them:
- Democrats won both chambers of Congress (early counts: Senate 54–44 with two races open, House 228+), seated January
  2027; the President keeps the veto and has backed data centres (divided government).
- Democrats won governorships in Texas (Hinojosa: moratorium, end data-centre tax breaks), Ohio (Acton: block projects
  that miss standards), Georgia and Wisconsin (Crowley: moratorium, end sales-tax exemption). Most governors-elect of
  both parties favour making data centres pay their own grid costs; fewer back pauses (counts differ by source: Data
  Center Watch, Alston & Bird).
- Before the election the House passed data-centre grid-cost bills (one 249–176); a federal moratorium bill
  (Ocasio-Cortez / Sanders) has not moved. Campaign promises are not law.
A single flat number cannot foresee a Texas pause, cannot hit only Texas sites, and cannot let builders move elsewhere.

## 2. Decided by the owner

- **Three levels:** towns and counties, states, Congress.
- **The model decides what each government does**; the user does not set policies. The 2026 election results are the
  starting point.
- **Towns and counties: a chance per project** of being blocked or delayed (not players).
- **Order:** finish restraint Tasks 1–9 first (opposition stays the simple national signal meanwhile), then build this,
  then one calibrate → ablate → refit rerun for both (restraint Task 10 moves to after this step).

## 3. Goals, non-goals, anti-goals

Goals
- Congress and each major data-centre state choose a data-centre policy each quarter, with the reasons on the canvas.
- Each project faces a local chance of block or delay that responds to what the model tracks.
- Policies hit only the sites they cover; hyperscalers can shift new building to other states or slow down.
- The restraint "opposition" warning sign is fed by this step's result instead of the flat national number.

Non-goals
- Elections forecast by the model (the next federal election, 2028, and state elections stay outside: control after
  them is a condition the user can see, held at today's control).
- Countries outside the US (Ireland, Netherlands, Singapore pauses): later.
- Courts and federal preemption fights: shown as a note when relevant, not modelled.
- Every one of 50 states: only states where the model places data-centre capacity.

Anti-goals
- Policies forced by date or tuned until a named state "pauses on schedule".
- A Democratic win treated as an automatic pause: party sets the starting lean, not the choice.
- Unlabelled judgment: nearly all politics settings are assumptions (history is too short to fit them); each is shown
  as such with a range.
- A policy with no effect on where or how fast capacity is built (decoration).

## 4. Approaches considered

Sequencing (owner picked A):
- **A. Restraint first, then politics, then one rerun** — each half testable alone; one full rerun.
- B. Fold politics into the restraint plan — holds back ready work; harder to check.
- C. Politics first — leaves the "race at +30%" problem open longest.

Who decides policy (owner picked the model): players like the export-control government, rather than conditions set
by the user (simpler, but explains and foresees nothing).

Local level (owner picked a chance per project) rather than named hotspot counties as players (more detail, much more
data).

## 5. The players

5.1 **Congress** (one player; `us-congress`). Each quarter from 2027Q1 it chooses one of: nothing; grid-cost rule (data
centres pay for the grid upgrades and power they need); permitting change (faster approvals with conditions); national
pause on new permits. A choice becomes law only with the President's signature or a two-thirds override; the player
weighs the chance of a veto (the President's lean and the vote margin in each chamber), so it prefers what can be
signed. Before 2027Q1 the sitting Congress is the player, with its own control.

5.2 **States** (one player each; governor and legislature together). Choices: nothing; conditions (grid costs, water
rules, end of tax breaks); pause new permits; or loosen (new tax breaks, faster permits). Inputs: party control of the
governorship and each chamber (trifecta or split) from election results; the governor's stated position (sourced
campaign promise, scaled −1 pro to +1 restrict); local opposition in the state (5.3); data-centre tax revenue and jobs;
electricity price rises in the state; neighbours' policies.

5.3 **Towns and counties — chance per project.** Each new site or capacity request has a quarterly chance of being
blocked (dropped) or delayed (energised later). The chance rises with: data-centre MW already in the state relative to
its size; local electricity price rises; water stress; the state's policy (a pause makes local blocks moot, conditions
lower them); and the national level of opposition. The overall level is checked against Data Center Watch counts of
projects blocked or delayed (US$ and number). Deterministic on the One path (expected values); drawn in the 2,000-run
view.

## 6. Why each government chooses (new theories, each switchable and kept only if it earns its place)

| Theory | What it says | Where it enters |
|---|---|---|
| Voter pressure (median voter; Downs 1957) | Governments move toward what voters want; data-centre polls and local opposition raise the payoff of restricting | states, Congress |
| Interest groups / jobs (Stigler 1971; Olson 1965) | Concentrated winners (builders, utilities, unions on construction) lobby for loosening; tax revenue and jobs raise its payoff | states, Congress |
| State competition for investment (Tiebout 1956; race to the bottom) | A state that restricts loses projects to neighbours; the loss weighs against restricting | states |
| Policy diffusion (Berry & Berry 1990; Walker 1969) | States copy neighbours' and peers' policies | states |
| Veto players (Tsebelis 2002) | Split control and a presidential veto make big changes less likely; status quo favoured | states, Congress |
| Party lean | The governing party sets a starting lean (not a choice) | states, Congress |

Choice by quantal response with a status-quo bonus, as in the export-control government. Weights are judgment priors
labelled as assumptions with ranges; where state history exists (2024–2026 bills and tax-break changes) they are
checked against it, and the ABC run (Step P upgrade 5) gives ranges.

## 7. Effects on the model

- **Sites get a state.** Named sites (`data/manual/sites.csv`) gain a `state` column where known. Model-made capacity
  and requests in a power region are split across that region's states by each state's sourced share of data-centre
  load (e.g. LBNL or EIA state estimates), and new requests lean away from restricting states (shares × (1 − policy
  cost)) — the way builders move.
- **Conditions** add a cost per MW (grid costs, water) to sites in that state, entering hyperscaler profit; ending tax
  breaks adds the lost exemption.
- **A pause** stops new requests and not-yet-energised sites in that state from being energised while it lasts.
- **Federal rules** apply to all US sites.
- **Local block/delay** removes or postpones the site's MW.
- **Restraint link:** the restraint warning sign "opposition" becomes the share of the firm's planned MW facing a pause,
  conditions or local block risk (0–1), replacing the flat national dollar figure.

## 8. Data (each with source, date known and status)

1. 2026 election results: governor and chamber control by state; Congress seats (AP / official results).
2. Governors-elect positions on data centres (campaign statements via press; Data Center Watch; Alston & Bird) —
   `secondary` unless from the candidate's own site.
3. State data-centre bills and tax-break changes, 2024–2026 (NCSL or state legislature sites).
4. Federal bills and votes (congress.gov, allowed): Ratepayer Protection Act, the 249–176 grid-cost bill, permitting
   package, moratorium bill; status as of each date.
5. Data-centre polls (national and state, sourced).
6. Data Center Watch: projects blocked or delayed (US$ and count), by state where given.
7. State share of data-centre load (LBNL `eta-publications.lbl.gov`, EIA).
8. State electricity price changes (EIA, allowed) and water stress (sourced index).

## 9. Canvas

- Congress and each state appear as players; their decision shows the options, the parts (voters, jobs, competition,
  neighbours, veto) and the reason, like the export-control decision.
- A state's policy shows on its sites (marker and hover: "Texas pause on new permits since 2027Q3: …").
- Local blocks and delays appear as events on the timeline.
- Conditions panel: party control after future elections (held), shown so the user sees the assumption.

## 10. Constraints

- Python owns statistics (load shares, checks against Data Center Watch, any weight fitting); TypeScript owns the
  players and effects. Missing estimates stop the run with "estimate missing".
- One path deterministic; only the model decides; every judgment weight a labelled assumption in
  `config/engine-params.json`.
- The backtest gate is unchanged, but state and federal politics barely existed before 2025, so the gate cannot really
  test this part; the canvas says so.
- Work inline, self-review only.

## 11. Left to the builder

- Exact list of states (those with model capacity; expected around 8–10).
- Scaling of each input, the veto-chance formula, the cost per MW of each condition (sourced where possible).
- How the local chance is set from Data Center Watch counts.
- Module layout and tests.

## 12. Calls made in writing this up (owner can overrule)

- The President is not a player: a fixed pro-data-centre lean that sets the veto chance, until the 2029 term (held
  after, shown as a condition).
- Congress also has a "pre-empt state limits" option (the administration has pushed federal pre-emption of state AI
  rules); unlikely under a Democratic Congress, but the model may choose it.
- States can loosen as well as restrict, so states without new limits can compete for the projects others turn away.
- Policies take effect the quarter after they are chosen (laws need time to pass and start).

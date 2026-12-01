# Power, bankruptcy and startups — design

- Date: 2026-12-01
- Status: draft for the owner's approval
- Owner: the fund's investing manager (the user). Builders: Claude sessions.
- Extends: `docs/superpowers/specs/2026-11-26-ai-demand-model-design.md` (the main design). Where this document is
  silent, the main design holds. Where they differ, this document wins and says so.
- Evidence read for this design (owner-supplied): Mughees, Li, Chen & Li, "AI Data Centers Meet Electrical Grids: A
  Review of Power Challenges and Coordinated Solutions" (arXiv 2610.09060, Oct 2026); Chen, Wang, Colacelli, Lee & Xie,
  "Electricity Demand and Grid Impacts of AI Data Centers: Challenges and Prospects" (arXiv 2509.07218v6, Aug 2026).
  Copies: `research_notes/power/` (to be added with the first plan).

## 1. Intent

The owner watched a podcast arguing two things: (1) if OpenAI, Anthropic or a neocloud went bankrupt the damage would
spread, and (2) power is the constraint — not electricity as such, but the lines, poles, transformers and grid
connections that carry it. The owner then added a third: startups disrupt. Anthropic was a startup three years ago;
today's startups may struggle to get compute because it is scarce, but that can change; and in the dotcom era the early
front-runners were often not the long-run winners (Google, Facebook came later).

All three bear directly on the fund's question — "is AI a bubble, and who absorbs the losses?" — and on NVIDIA:

- Power decides how many accelerators can be switched on, and where. A firm with GPUs but no grid connection earns
  nothing while its debt comes due.
- Failures spread through contracts, collateral (GPU prices) and lenders. The historical pattern (railways, telecom
  fibre) is that capacity eventually gets used and the financiers are wiped out.
- Startups take revenue from incumbents, divert chip spending away from NVIDIA, and become the second generation that
  inherits cheap capacity after a bust.

## 2. Goals, non-goals, anti-goals

**Goals**

- Power is modelled where it binds: at each firm's sites, through grid-connection delays, with a regional adequacy
  ceiling on top. Stranded GPUs (installed but not energised) show up in revenue, cash and default tests.
- The model itself finds who fails and how it spreads (main design §8.5), including spreads that respond to failures.
- Startups — new labs, new neoclouds, and chip and AI-infrastructure startups — are modelled as individual firms whose
  outcomes are lopsided (one usually breaks out per group) and whose leaders can change over time, including companies
  not yet founded.
- Startup, power and failure results are reported mainly as odds across the 2,000-run Range of outcomes, which is the
  view the owner will use.

**Non-goals**

- A user-chosen failure ("what if OpenAI fails in 2027") — **ruled out by the owner (2026-12-01)**: only the model
  decides who fails.
- A re-roll button or any way to pick an individual random story — **ruled out by the owner (2026-12-01)**.
- Grid engineering (stability, oscillations, ride-through). The papers cover it; it does not move money in the model.
- Water, community opposition and carbon as model drivers. They can delay a site; they enter only through the
  connection-delay distribution, not as separate mechanics.
- Modelling every startup individually by hand. The startup list comes from data (§6.2), not memory.

**Anti-goals (failure even if it "works")**

- Today's front-runners baked in as the winners (owner, 2026-12-01: "the front runners today might not be the front
  runners next year").
- Startups averaged into group shares that hide the breakout ("usually there is one big grower in a group").
- A single random story shown as if it were the forecast.
- Power treated as a global pool any firm can draw on.
- Mechanisms that cannot be checked against anything. Every new theory either passes the backtest gate or passes named
  pattern checks (§7), and is labelled when it passes only the latter.

## 3. Constraints

All of the main design's §4 constraints hold (public data only, browser only, no server, team cannot read code). In
addition:

- **One path stays fast and deterministic** (main design §8.6). Startup luck in One path uses a fixed luck setting
  until phase 6; see §5.3.
- **Rules mode stays byte-identical.** `data/build/engine-baseline-rules.json` must not change; all new mechanics run
  in games mode only (as the phase 4 fixes did).
- **The backtest gate stays.** Each step reruns calibration, ablation and the gate (`npm run engine:ablate`,
  `npm run engine:baseline`). A step that breaks the gate is not done.
- **Network:** new data hosts (e.g., LBNL, NERC, FERC, ISO sites, company IR pages for neoclouds) need adding to the
  environment's allowlist when a plan first needs them.

## 4. Approaches considered

1. **One at a time in the main design's order:** power → bankruptcy → startups → 2,000 runs. Clean and testable, but
   startups would arrive before the 2,000 runs, so their luck would show only as one fixed story — the view the owner
   said they will not use.
2. **Thin slice of all three, then deepen.** Shows the interactions soonest, but three half-built mechanisms are hard
   to validate, every pass reruns calibration, and the thin versions get rebuilt — the most usage for the least
   certainty.
3. **One at a time, with the 2,000 runs before startups:** power → bankruptcy → 2,000 runs → startups, with startup
   data collection running alongside from the start. **Chosen by the owner (2026-12-01).** Each step depends on the
   one before (failures need stranded GPUs; startups need failures and odds), and startup luck lands straight in the
   view the owner uses.

## 5. Build order

| Step | Main-design phase | What the owner sees at the end |
|---|---|---|
| A. Power | 4b (extended here) | Each firm's energised vs contracted power; stranded GPUs; power as the binding limit with reasons on the canvas |
| B. Bankruptcy and contagion | 5 | Failures the model finds, spreading through contracts, collateral and lenders; spreads that react |
| C. Range of outcomes | 6 | 2,000-run fan charts and odds, including power and failure odds |
| D. Startups | new phase **6b** | Startup odds: breakouts, leader turnover, "not yet founded" leaders, NVIDIA share lost |
| D0. Startup data | alongside A–C | A sourced startup database (no engine changes) |

Each step gets its own build plan under `docs/superpowers/plans/`. The 4c demand refit stays where the main design put
it (after 4b); it is not part of this document.

### 5.1 Step A — Power (phase 4b, extended)

**What the evidence says** (both papers):

- Regional energy surplus does not establish that a particular connection point can serve a large campus. Deliverable
  capacity depends on transmission limits, transformer availability and local grid strength (Mughees et al., §I).
- AI campuses reach hundreds of MW within a few years; transmission planning, permitting and construction take 7–10
  years (Mughees et al., §III-E/IV); transmission and distribution upgrades "often require 5–10 years" and overloaded
  queues cause multiyear delays in Northern Virginia (Chen et al., §IV-A).
- Firms work around delays: non-firm or curtailable connections (faster, but the operator can cut them in stress),
  on-site gas (1–2-year build), small nuclear (2028–2032) (Mughees et al., Table III, §IV-A4).
- Demand is concentrated: about 15 US states held ~80% of data-centre load in 2023 (Chen et al.). Great Britain's
  demand queue grew from 41 GW to 125 GW against a 45 GW peak, ~50 GW of it data centres (Mughees et al., policy
  table). Much queued demand is speculative "ghost demand"; PJM treats loads more than three years out as non-firm and
  discounts them (Mughees et al., §IV-A).

**What gets built**

1. **Sites.** Each power-using firm in the model (hyperscalers, neoclouds, labs that build, SPVs) holds a list of
   sites, or one aggregate site where no site data exists. A site has: region, contracted MW, energised MW by quarter,
   connection type (firm / non-firm / on-site generation), and expected energisation date.
2. **Energised capacity, not consumption.** A firm can run accelerators only up to its energised MW (converted with
   the existing `kwPerAccelerator` and `powerLoadFactor`). GPUs beyond that are **stranded**: they depreciate, earn no
   rent, and their financing still comes due. Stranded GPUs feed Step B's default tests and fire sales.
3. **Connection delay.** New MW are energised after a delay drawn from a regional distribution built from interconnection
   evidence (queue durations, completion rates). In One path the delay is the distribution's median; in Range of
   outcomes it is drawn per site per run, with shared regional shocks (one transformer shortage delays many sites at
   once — Mughees et al. on correlated development risk).
4. **Firm response when stuck (games mode decision).** Wait; build on-site gas (1–2 years, dearer per MW, emissions are
   not modelled); or take a non-firm connection (faster, with a curtailment rate in stress quarters). Utility as in
   phase 4: value of the energised capacity over the horizon minus cost.
5. **Regional adequacy ceiling.** On top of the sites: US by region (NERC assessment areas, from the Long-Term
   Reliability Assessment reserve margins and EIA plant data), rest of world as one total (the existing IEA path).
   Total energised MW in a region cannot exceed its adequacy headroom.
6. **Ghost demand.** Announced site MW are realised at derated rates by maturity (PJM-style firmness tiers), reusing the
   reference-class realisation machinery from phase 4.
7. **The power condition.** The model's own forecast becomes the default line for "power available to data centres",
   which unlocks for dragging (main design §9 said locked until 4b). The user drags the regional ceiling; the site
   mechanics stay model-driven.
8. **Bottleneck theory (new switch `bottleneck`).** Whoever owns the binding constraint captures pricing power: when
   CoWoS, HBM or power binds, TSMC's, SK Hynix's or energised-capacity owners' margins rise with the shortfall. Test:
   TSMC and SK Hynix margins in 2023–2026 against the quarters each bound.

**Data (to source in the Step A plan)**

- Company filings: neoclouds that report contracted vs active power (CoreWeave reports both, and Nebius may — **to
  verify** against filings); hyperscaler capex and site announcements; the deal database's existing GW figures
  (e.g., Stargate Abilene, OpenAI–Oracle 4.5 GW, Anthropic–Google ~3.5 GW, OpenAI–Cerebras 750 MW).
- LBNL "Queued Up" interconnection data (durations and completion rates; generation queues as a proxy where load-queue
  data is missing — Mughees et al. cite ~1,312 GW of generation and 749 GW of storage seeking interconnection at the
  end of 2025).
- NERC Long-Term Reliability Assessment (reserve margins by area); EIA-860 plant data; FERC large-load orders (2026).
- Transformer and switchgear lead times from public reporting, labelled secondary.

### 5.2 Step B — Bankruptcy and contagion (phase 5)

The main design's §8.5 holds in full: default tests by company type, Eisenberg–Noe clearing with bankruptcy costs,
guarantees turning into obligations, DebtRank-style losses short of default, fire sales into a GPU price index,
recoveries, lender decisions, lender runs (global games), equity reflexivity, Minsky labels. Additions and decisions:

- **Only the model decides who fails** (owner, 2026-12-01). There is no forced-failure setting.
- **Spreads respond to failures.** Today `creditSpread` is a pure input path. It becomes the condition's base line plus
  a model-generated stress premium driven by realised losses and lender pull-back. The user still drags the base line.
- **Stranded power feeds failure.** Step A's stranded GPUs enter the default tests (no rent, debt due) and, when sold,
  the fire-sale price index (wrong-way risk: GPU resale falls exactly when tenants fail).
- **Named lenders can be hurt.** Today lenders and aggregates never default (`NEVER_DEFAULT` in `layers/finance.ts`).
  Named lenders (Blue Owl, Apollo, etc.) take losses, can become distressed and cut lending; aggregates (banks, bond
  market, `private-credit-other`) still do not default but their lending capacity shrinks with losses.
- **Telecom-era pattern check** (main design §13): in a bust, supplier revenue declines fall in telecom-era ranges, and
  infrastructure builders, not end users, absorb most losses.
- **Canvas:** each failure is a red line with its reason ("Stranded: 400 MW of GPUs without a grid connection; $2.1B
  due; credit closed at 9 points").

### 5.3 Step C — Range of outcomes (phase 6)

The main design's §8.6 holds in full (two ensembles of 2,000 runs, workers, common random numbers, ensemble weighting,
sensitivity). Additions:

- **Separate random streams** for power delays and (in Step D) startup luck, so the "your view" vs "forecast range"
  comparison stays common-random-number clean.
- **Odds for this document's outputs:** probability each firm fails by year; probability power binds by year and
  region; stranded MW ranges.
- **One path and luck (builder's call recorded here, owner may override):** One path keeps the user's conditions and
  uses a fixed luck setting so it stays instant. Once Step C exists, a background pass runs a small set of luck draws
  with the user's conditions held fixed and swaps in the draw closest to the median on the headline outputs
  (NVIDIA revenue, number of failures), labelled "most typical story". No button; nothing for the user to choose.

### 5.4 Step D — Startups (new phase 6b)

**Who:** three populations, each made of individual firms:

1. **New labs** — challengers to OpenAI, Anthropic, Google and others.
2. **New neoclouds** — new GPU-rental and AI-infrastructure operators.
3. **Chip and AI-infrastructure startups** — sub-grouped as inference chips, training chips, interconnect/photonics,
   and China domestic (that sub-group sits inside the export-control game, not the open market).

Each population starts with **named startups that have sourced data** (from D0) plus **unnamed entrants that arrive
over time** — so a company founded in 2028 can lead its group by 2030. Existing pieces are absorbed: the
`ai-startups` aggregate entrant in `players/lab-competition.ts` becomes the lab population; entities already listed
(Cerebras, Groq, Lambda, Crusoe, IREN, Applied Digital, Mistral, Cohere, Perplexity, etc.) become named members where
their data supports it.

**How a startup's quarter works**

- **Entry.** New firms arrive at a rate tied to venture funding available (the VC player), equity sentiment, and where
  the current bottleneck is (bottleneck theory: when chips are scarce, chip challengers get funded; when power binds,
  operators with their own generation do).
- **Growth: rich-get-richer with luck.** Each firm grows by a random shock plus an edge for size and funding (VCs fund
  winners more; scarce chips go to bigger customers; customers trust proven firms). This produces the lopsided
  "one big grower per group" pattern. Its strength is calibrated, not guessed (§7).
- **What resets the edge** (so leaders can change):
  - *Technology generations:* new approaches arrive at random; entrants built on the newest generation start without
    incumbents' sunk positions (lab competition already lets challengers leapfrog via the replacement effect).
  - *Bottleneck shifts:* an advantage built on chip access counts for less when power binds.
  - *Busts:* Step B failures free cheap capacity that later entrants inherit (the dotcom/telecom pattern).
- **Compute access.** When chips are supply-bound, NVIDIA's allocation (phase 4) serves big and linked customers first;
  startups get what is left. As supply loosens, startups get more. With the bricolage switch on, a short startup
  substitutes (open models, older GPUs, alternative chips, smaller models) instead of stalling.
- **Exits.** Fail (funding, power or credit runs out — Step A and B mechanics); acquired or licensed by an incumbent
  (resource dependence: the more an incumbent depends on what the startup controls, the likelier the purchase);
  or keep growing.
- **Effect on the rest of the model.** Lab startups take revenue share in the lab logit; neocloud startups compete for
  leases and borrow to build; chip startups take a share of accelerator spending (mostly inference) that grows when
  NVIDIA is supply-bound or expensive — this is NVIDIA revenue lost, the model's headline output.

**Outputs (mainly in Range of outcomes):** for example, "a company not yet founded leads inference chips by 2030 in
22% of runs"; "today's leading neocloud still leads in 2030 in 40% of runs"; "startups take more than 5% of NVIDIA's
market in 30% of runs (median 2.1%)"; "Cerebras is the breakout in 12% of runs". The numbers here are illustrations,
not results.

### 5.5 Step D0 — Startup database (alongside Steps A–C)

A sourced list built the same way as the deal database (verification status, as-known-at dates), not from memory or a
search engine's first page. For each startup: population and sub-group, founding date, funding rounds (amount, date,
lead investors), announced deals and customers, revenue where disclosed (e.g., Cerebras's IPO filings), compute or
power contracted, and exit (acquired, licensed, failed) with date. The owner noted there are many more than the three
first named (Cerebras, Groq, Etched); a starting checklist from memory, **all to verify**: SambaNova, Tenstorrent,
d-Matrix, MatX, Positron, Rebellions, FuriosaAI, Axelera, Hailo, Lightmatter, Ayar Labs, Celestial AI, Enfabrica,
Graphcore, Cambricon, Biren, Moore Threads, MetaX, Enflame; neoclouds Crusoe, Lambda, Together AI, Fluidstack, Nscale.
Reported exits to verify: NVIDIA–Groq licensing (Dec 2025), SoftBank–Graphcore (2024), NVIDIA–Enfabrica,
Marvell–Celestial AI.

## 6. New theory switches

Added to `config/theories.json` with the existing shape (`enabled`, `where`, `note`), decided by ablation like the
others:

| Switch | Where | What it does | Source |
|---|---|---|---|
| `bottleneck` | suppliers, power owners, startup entry | Pricing power and entry follow the binding constraint | Adner & Kapoor (2010); Hannah & Eisenhardt (2018) |
| `effectuation` | startup entry | Enter when the loss is affordable, not only when expected profit beats entry cost (today's rule) | Sarasvathy (2001) |
| `bricolage` | startup compute | Short startups substitute (open models, older GPUs, alternative chips) instead of stalling | Baker & Nelson (2005) |
| `resourceDependence` | acquisitions, own chips, stakes | Firms reduce dependence on scarce resources others control: stakes, own chips, buying startups | Pfeffer & Salancik (1978) |
| `preferentialAttachment` | startup growth | Rich-get-richer growth (off = proportional random growth only) | Gibrat; Simon (1955) |
| `disruptionResets` | startup growth | Technology generations and bottleneck shifts reset incumbents' edge | Tushman & Anderson (1986); Christensen (1997) |

The owner proposed `bottleneck`, `effectuation`, `bricolage` and `resourceDependence` (2026-12-01); the last two rows
are the builder's proposal to make the rich-get-richer and reset mechanics switchable and testable like every other
theory.

## 7. Calibration and validation

- **Backtest gate** (main design §13) reruns at every step. Step A and B mechanics touch 2023–2026 (CoreWeave's power
  ramp, credit spreads), so they can affect the gate.
- **Where the backtest cannot separate a theory** (likely for most startup switches — few startups have revenue
  history), it ships only if it passes named **pattern checks**, and is labelled "passes pattern checks, not
  backtested":
  - CoreWeave's rise among neoclouds 2023–2025; Anthropic's climb among labs; Groq absorbed by an incumbent.
  - Concentration: the top firm's share in each population close to what is observed today.
  - **Leader turnover:** how often a sector's leader is still the leader 3–5 years later, measured on past tech cycles
    (dotcom internet services, telecom equipment and carriers, PCs and semiconductors). The owner's point that early
    front-runners often lost in the dotcom era is to be matched, not assumed; history is mixed (in early autos, early
    entrants mostly won — Klepper), so the turnover rate is measured.
  - Venture outcome skew: the share of value from the top few firms per cohort.
  - Telecom-era bust ranges (Step B) and "Clouds of Credit" contagion share (main design §13).
- **Power checks:** stranded-capacity episodes and connection-delay medians reproduce what filings and queue data show
  for 2024–2026.

## 8. Decided by the owner (2026-12-01)

- Order: option 3 — power → bankruptcy → 2,000 runs → startups, with startup data collected alongside.
- Power hits individual firms (sites and grid connections), not just a global pool — after reading the two papers.
- Only the model finds who fails; no forced failures.
- Startups include new labs, new neoclouds, and chip and AI-infrastructure startups — many more than three names.
- Startups are individual firms with lopsided outcomes, not averaged groups.
- Front-runners must not be assumed to win; later entrants can lead.
- No re-roll button; the 2,000-run view is the main use.
- Theories to include: bottleneck theory, effectuation and bricolage, resource dependence.

### Later the same day (owner, 2026-12-01, during Step A)

- **Hosting:** the tool runs on the owner's own computer (`npm run dev`); not Vercel (Pro not available). GitHub Pages
  or a login-protected free host stays possible later.
- **Accuracy before speed:** the main design's "Range of outcomes within a few seconds" budget is dropped; more runs
  and richer mechanics are preferred, and slow loading is acceptable.
- **Languages — option A:** Python for data preparation and all statistics (estimates, fits, forecast benchmarks,
  backtest scores, calibration, sensitivity, default-odds maths), writing JSON the engine reads; TypeScript stays for
  the quarter-by-quarter simulation and the canvas. This replaces the main design's "TypeScript only, no Python"
  (§14). The move gets its own design and plan after Step A, before Step B.

## 9. Builder's calls (owner may override)

- Regional ceiling: US by NERC area first; rest of world as one total.
- One path luck: fixed setting, later replaced by a background "most typical story" pass (§5.3).
- Spreads: base line (user-draggable) plus a model stress premium.
- Aggregates never default but lose lending capacity; named lenders can be distressed.
- China domestic chip startups live inside the export-control game.
- Two extra switches: `preferentialAttachment`, `disruptionResets`.
- Emissions, water and community effects only through connection delays.
- The backtest gate runs One path with the fixed luck setting (startup luck and drawn power delays at their fixed
  values), so the gate stays deterministic; luck is judged by the pattern checks and, after Step C, by interval coverage.
- Builder check done by the author (no reviewer subagent, to save usage); no questions for the owner came out of it.

## 10. Left to the builder (in each step's plan)

- Exact functional forms (delay distributions, stress-premium mapping, growth equation, entry rate) and their
  parameters, subject to calibration and the gate.
- How many unnamed entrants per population, and the technology-generation arrival rate, within calibration.
- Canvas details for stranded power, failures and startups, within the locked visual design (main design §6).
- How sites are drawn on the canvas, and whether small firms are grouped visually (not in the engine) to avoid
  clutter.
- Run-time budget: keep One path near-instant and the 2,000-run view within a few seconds (main design §4).

## 11. To verify before relying on it

- Which neoclouds report contracted vs active power, and the figures.
- The reported startup exits listed in §5.5.
- Whether public load-interconnection queue data exists by region, or only generation queues (then generation queues
  are used as a proxy and labelled).
- The paper figures quoted in §5.1 are as stated in those papers; the primary sources they cite (NERC, Ofgem/NESO,
  PJM) are checked when the Step A plan sources data.

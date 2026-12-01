# Step A — Power (phase 4b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Power hits individual firms: each firm's sites get energised only after realistic grid-connection delays, GPUs beyond energised power are stranded (no rent, costs and debt still due), stuck firms choose how to respond, and a regional adequacy ceiling sits on top and becomes the default power line.

**Architecture:** A new sourced site database (`data/manual/sites.csv` → `data/build/sites.json`, read through `AsOfData.sites`) plus power series in the existing series format. A new engine module `src/engine/power/` holds site state, energisation, the regional ceiling and the model-built power line. The clouds layer scales each cloud's rent by its usable (energised) share; a new player decides wait / on-site gas / non-firm. Everything runs in games mode only (`s.power` is undefined in rules mode), so the rules reference stays byte-identical.

**Tech Stack:** TypeScript, Vitest, zod, tsx scripts (existing project stack).

**Spec:** `docs/superpowers/specs/2026-12-01-power-credit-startups-design.md` §5.1 (and the main design `docs/superpowers/specs/2026-11-26-ai-demand-model-design.md` §8.3, §9).

## Global Constraints

- Games mode only: every new mechanic is skipped when `s.theories` is undefined; `data/build/engine-baseline-rules.json` must stay byte-identical (check with `git diff --exit-code data/build/engine-baseline-rules.json` after `npm run engine:baseline`).
- Public data only; every data row carries `source_url`, `source_title`, `as_known_at`, `retrieved` and a status (`primary` / `secondary` / `unverified`) exactly like `data/manual/series.csv`.
- Units: sites and firm power in **MW**; the power condition stays in **GW**; accelerators from power use the existing conversion `MW × 1000 × powerLoadFactor / kwPerAccelerator` (as `supplyCapacity` does today).
- A games-mode run from a 2024 origin stays under **200 ms** (existing test `review-fixes.test.ts` "a games-mode run from a 2024 origin stays under 200 ms").
- The backtest gate must still pass after Task 9 (`npm run engine:ablate` prints `gate PASSED`).
- New data hosts (LBNL, NERC, FERC, ISO sites, company IR pages) may be blocked by the environment's network allowlist: when a fetch is refused by the proxy, stop that source, record it in the ledger, and ask the owner to approve adding the host (the environment tools show an approval prompt). SEC (CoreWeave and Nebius filings) is already allowed.
- The owner asked to save usage: execute inline (superpowers:executing-plans), no subagents unless the owner says otherwise.

## Review Focus

1. A cloud with no site rows and no installed GPUs (Lambda before it enters) — no division by zero; usable share 1, no stranded event.
2. The user drags the power line to 0 (or far below today's load) — every pending site is delayed, rent falls with usable share, no NaN or negative MW anywhere.
3. A site whose expected energisation date is before `asOf` but which was not fully energised as of `asOf` — it is late, not energised in the past: its remaining MW get the regional delay counted from `asOf`.
4. A defaulted or inactive cloud keeps its sites — they are excluded from the regional ceiling allocation so they do not hold headroom others could use.
5. Rolling backtest origins (earlier `asOf`) — only sites and series known by that `asOf` are used; history quarters are replayed from actuals untouched.

---

### Task 1: Site database (schema, loader, build, as-of view)

**Files:**
- Create: `src/data/sites.ts`, `data/manual/sites.csv` (header + 2 sourced rows to start), `config/power-regions.json`
- Modify: `src/data/schema.ts` (add `SiteRowSchema`), `scripts/data/build-all.ts` (write `data/build/sites.json`; add `'power'` to `PHASE4_FILES` and create an empty-but-headed `data/manual/power.csv`), `src/engine/asof.ts` (`BuildFile` gains `'sites'`; `AsOfData.sites`), `src/engine/node-io.ts` (load `sites.json`), `scripts/data/check-build-fresh.ts` if it lists build files
- Test: `tests/data/sites.test.ts`, `tests/engine/asof.test.ts`

**Interfaces:**
- Produces:
  - `SiteRow` (zod-inferred): `{ siteId: string; owner: string; region: string; mw: number; connection: 'firm' | 'non-firm' | 'onsite'; expectedEnergised: string /* YYYY-MM-DD */; energisedMw: number; asKnownAt: string; sourceUrl: string; sourceTitle: string; retrieved: string; status: 'primary' | 'secondary' | 'unverified' }`. CSV columns: `site_id,owner,region,mw,connection,expected_energised,energised_mw,as_known_at,source_url,source_title,retrieved,status`. Several rows per site are versions; the latest `as_known_at` ≤ asOf wins.
  - `loadSites(csv: string, entityIds: ReadonlySet<string>, regionIds: ReadonlySet<string>): SiteRow[]` in `src/data/sites.ts` — throws naming the row on an unknown owner, unknown region, `energised_mw > mw`, or a bad date.
  - `AsOfData.sites: readonly SiteRow[]` — one row per site (latest version known by asOf).
  - `config/power-regions.json`: `{ regions: [{ id: string; name: string; kind: 'nerc-area' | 'rest-of-world' }] }` with the NERC LTRA assessment areas used (at least `PJM`, `ERCOT`, `MISO`, `SERC-E`, `SERC-C`, `SPP`, `NPCC-NY`, `WECC-SW`, `WECC-NW`, `WECC-CA`) plus `us-other` and `rest-of-world`.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/data/sites.test.ts
it('keeps the latest version known by asOf and rejects bad rows', () => {
  const csv = HEADER + '\n' +
    'abilene-1,oracle,ERCOT,1200,firm,2026-06-30,200,2025-03-01,https://x,t,2026-12-01,secondary\n' +
    'abilene-1,oracle,ERCOT,1200,firm,2026-06-30,900,2026-09-01,https://x,t,2026-12-01,secondary';
  const rows = loadSites(csv, new Set(['oracle']), new Set(['ERCOT']));
  expect(rows).toHaveLength(2);
  expect(() => loadSites(csv.replace(',900,', ',1300,'), new Set(['oracle']), new Set(['ERCOT']))).toThrow(/energised_mw/);
  expect(() => loadSites(csv, new Set(['oracle']), new Set(['PJM']))).toThrow(/region/);
});
// tests/engine/asof.test.ts
it('AsOfData.sites holds one row per site, the latest known by asOf', () => {
  const v = asOfView(buildWithSites, '2026-01-01');
  expect(v.sites.find(x => x.siteId === 'abilene-1')?.energisedMw).toBe(200);
  expect(asOfView(buildWithSites, '2026-10-01').sites.find(x => x.siteId === 'abilene-1')?.energisedMw).toBe(900);
  expect(asOfView(buildWithSites, '2024-01-01').sites).toEqual([]); // Review Focus 5
});
```

- [ ] **Step 2: Run them to verify they fail** — `npx vitest run tests/data/sites.test.ts tests/engine/asof.test.ts`. Expected: FAIL (`loadSites` not defined / `sites` undefined).
- [ ] **Step 3: Implement** `SiteRowSchema`, `loadSites`, the build step (`data/build/sites.json` as an array of rows) and `AsOfData.sites` (filter on first use, like series).
- [ ] **Step 4: Run tests and the build** — `npx vitest run tests/data tests/engine/asof.test.ts && npm run data:build && npm run data:check-fresh`. Expected: PASS; `data:check-fresh` reports a difference only because `sites.json` is new — commit it.
- [ ] **Step 5: Commit** — `feat(data): site database with as-of versions`.

### Task 2: Power data entry (sites, firm power, regional series)

**Files:**
- Modify: `data/manual/sites.csv`, `data/manual/power.csv` (series format), `config/power-regions.json`
- Create: `docs/data/power-data.md` (what each file holds and where it comes from, as `docs/data/phase4-data.md` does), `research_notes/power/` (the owner's two papers' key quotes with page refs, copied from the design §5.1)
- Test: `tests/data/power-data.test.ts`

**Interfaces:**
- Produces series ids (all in `data/manual/power.csv`, read via `AsOfData.series`):
  - `power-contracted-<firm>` and `power-active-<firm>` (MW, quarterly, from filings; at least `coreweave`; `nebius` if its filings report it — verify).
  - `interconnection-duration-<region>` (quarters from request to energisation, median; LBNL "Queued Up" or ISO data; generation queues as a labelled proxy when load data is missing).
  - `adequacy-margin-<region>` (anticipated minus reference reserve margin, percentage points, by year, NERC LTRA) and `peak-demand-<region>` (MW, NERC LTRA).
  - `dc-load-<region>` (MW of data-centre load in the region at the latest known date; LBNL/EPRI/ISO reports; `us-other` and `rest-of-world` may be one point each).
- Sites: every campus in the deal database with a GW/MW figure (Stargate Abilene, OpenAI–Oracle 4.5 GW, Ohio backstop ~4.25 GW, Anthropic–Google ~3.5 GW, OpenAI–Cerebras 750 MW, Colossus, Stargate UAE 200 MW / 1 GW, etc.) plus each modelled cloud's announced campuses found in its filings. Owners must be entity ids in `config/entities.json`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/data/power-data.test.ts
it('has the power data the engine needs, every row sourced', () => {
  const v = asOfView(loadBuild(), latestBuildDate(loadBuild()));
  expect(v.series('power-contracted-coreweave').length).toBeGreaterThan(0);
  expect(v.series('power-active-coreweave').length).toBeGreaterThan(0);
  for (const r of ['PJM', 'ERCOT', 'rest-of-world']) expect(v.series(`dc-load-${r}`).length).toBeGreaterThan(0);
  for (const r of ['PJM', 'ERCOT']) {
    expect(v.series(`interconnection-duration-${r}`).length).toBeGreaterThan(0);
    expect(v.series(`adequacy-margin-${r}`).length).toBeGreaterThan(0);
  }
  expect(v.sites.length).toBeGreaterThanOrEqual(10);
  expect(v.sites.every(s => s.sourceUrl.startsWith('http'))).toBe(true);
});
```

- [ ] **Step 2: Run it to verify it fails** — `npx vitest run tests/data/power-data.test.ts`. Expected: FAIL (empty series).
- [ ] **Step 3: Source and enter the data.** SEC first (allowed): CoreWeave 10-K/10-Q "contracted power" and "active power"; Nebius 6-K/20-F. Then LBNL, NERC, ISO reports (request allowlist additions as Global Constraints say). Every row sourced; secondary sources labelled. If a series cannot be sourced, leave it out and record `Ruling:` in the ledger — Task 3 falls back to params for missing regions.
- [ ] **Step 4: Run** — `npm run data:build && npx vitest run tests/data/power-data.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** — `data: power sites, firm power and regional series with sources`.

### Task 3: Site state and energisation

**Files:**
- Create: `src/engine/power/sites.ts`
- Modify: `src/engine/init.ts` (`EngineState.power?: PowerState`), `src/engine/run.ts` (call `initPower` when `theories` is set, at the forecast start), `config/engine-params.json` (new params below)
- Test: `tests/engine/power-sites.test.ts`

**Interfaces:**
- Consumes: `AsOfData.sites`, `AsOfData.series('interconnection-duration-<region>')` (Task 1–2).
- Produces:
  - `interface SiteState { id: string; owner: string; region: string; mw: number; connection: 'firm' | 'non-firm' | 'onsite'; energisedQuarter: QuarterKey; derate: number; aggregate: boolean }`
  - `interface PowerState { sites: SiteState[]; stuckMw: Record<string, number> }`
  - `initPower(view: AsOfData, s: EngineState, p: EngineParams): PowerState`
  - `acceleratorsFor(mw: number, p: EngineParams): number` (the Global Constraints conversion; `supplyCapacity` switches to it with identical arithmetic)
  - `energisedMw(s: EngineState, owner: string, qi: number): number`
  - `connectionDelayQuarters(view: AsOfData, region: string, p: EngineParams): number` — median of the region's series, else param `defaultConnectionDelayQuarters`
  - `requestPower(s: EngineState, owner: string, mw: number, region: string, qi: number, delay: number): void`
- New params (with `source` and `min`/`max` like existing ones): `defaultConnectionDelayQuarters` (from the median across regions in Task 2; if none, 16 with source "assumption — 3–5-year waits reported in Chen et al. §IV-A"), `ghostDerateNonFirm` (0.5, "assumption — PJM discounts loads 3–8 years out against milestone evidence"), `firmHorizonQuarters` (12, "PJM: loads energising within three years need a service obligation"), `buildingsCapexPerMw` (USD per MW of buildings capex; source it in Task 2 from public build costs, labelled).

Rules:
- A site row with `energisedMw ≥ mw` is energised at its `expectedEnergised` quarter (or earlier if `asKnownAt` shows it). A partly energised row splits into an energised part (energised now) and a pending part.
- Pending MW: energised at `max(expectedEnergised, asOf quarter + connectionDelay)` when `expectedEnergised` is before asOf (Review Focus 3); otherwise at `expectedEnergised`. Derate 1 within `firmHorizonQuarters` of the forecast start, `ghostDerateNonFirm` beyond. (The design says to reuse the reference-class realisation machinery; the PJM tiers are the realisation rule here because no site-level realisation cases exist yet — record as a `Ruling:`; cost if wrong: announced campuses are over- or under-counted until Step D0/B data adds cases.)
- Delays are the regional median (deterministic). Drawing delays per site per run, with shared regional shocks, is Step C (Range of outcomes), not this plan.
- Each modelled cloud without site rows gets one aggregate site, region `us-other`, energised at the start with exactly enough MW for its installed accelerators (no stranding at the start unless data says so).
- Each quarter, buildings arriving from the clouds layer's pipeline (`kind: 'buildings'`) call `requestPower(owner, costUsd / buildingsCapexPerMw, region of the owner's largest site, qi, delay)`, so a building can finish before its power.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/engine/power-sites.test.ts
it('an energised site counts from its quarter; a late site is delayed from asOf, not energised in the past', () => {
  const s = gamesState(); // fresh() with s.theories = shipped and initPower applied, fixture sites below
  expect(energisedMw(s, 'oracle', idx('2026Q3'))).toBe(900);            // energised part of abilene-1
  expect(energisedMw(s, 'oracle', idx('2026Q4'))).toBe(900);            // pending 300 MW not yet
  expect(energisedMw(s, 'oracle', idx(addQuarters('2026Q3', delayErcot)))).toBe(1200);
});
it('a cloud with no sites and no GPUs has no MW and nothing breaks', () => {  // Review Focus 1
  const s = gamesState();
  expect(energisedMw(s, 'lambda', s.q)).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(energisedMw(s, 'lambda', s.q))).toBe(true);
});
it('rules mode has no power state', () => expect(fresh().power).toBeUndefined());
```

Helpers such as `gamesState()` (a `fresh()` state with `s.theories = shipped` and `initPower` applied to a fixture view), `idx(q)`, `halvePower`, `contractedRentDue`, `stuckCase` and `chosenLabel` are local to each test file; `gamesCond` is `buildConditions(data, grid, asOf, { params, powerModel: true })`.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/engine/power-sites.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the module and the params; hook `initPower` into `run.ts` at the forecast start (games mode only) and `requestPower` where buildings arrive.
- [ ] **Step 4: Run** — `npx vitest run tests/engine/power-sites.test.ts && npx vitest run && npm run engine:baseline && git diff --exit-code data/build/engine-baseline-rules.json`. Expected: PASS; rules reference unchanged.
- [ ] **Step 5: Commit** — `feat(engine): power sites and energisation (games mode)`.

### Task 4: Regional ceiling and the model-built power line

**Files:**
- Create: `src/engine/power/regions.ts`
- Modify: `src/engine/conditions.ts` (`buildConditions` opts gain `powerModel?: boolean`), `src/engine/run.ts` (default conditions use `powerModel: true` when `theories` is set), `src/app/worker.ts` (same, when `bundle.theories?.decisionsMode === 'games'`), `config/condition-bounds.json` (`powerGw.locked` → `false`, remove `lockedReason`), `config/conditions.json` (`powerGw.rangeSourceLabel` names the regional model)
- Test: `tests/engine/power-regions.test.ts`, `tests/app/url-state.test.ts`

**Interfaces:**
- Consumes: Task 2 series; Task 3 `PowerState`, `energisedMw`.
- Produces:
  - `REGION_IDS: readonly string[]` (from `config/power-regions.json`)
  - `regionalCeilingMw(view: AsOfData, region: string, quarter: QuarterKey, p: EngineParams): number` — today's `dc-load-<region>` plus headroom: additions per year ≤ `max(0, adequacy-margin) / 100 × peak-demand` plus the share of planned generation that completes (`plannedGenerationCompletion` param, sourced from LBNL completion rates in Task 2); `rest-of-world` follows the IEA path minus the US total.
  - `modelPowerPath(view: AsOfData, grid: Grid, p: EngineParams): number[]` — GW per grid quarter = Σ regions; history quarters keep the published path.
  - `allocateCeiling(s: EngineState, view: AsOfData, qi: number, p: EngineParams): void` — when a region's energised MW would exceed its ceiling, the latest-requested pending sites slip by one quarter (repeat until within the ceiling); sites of defaulted or inactive owners are skipped (Review Focus 4). The ceiling is scaled each quarter by `c.powerGw.values[qi] / modelPowerPath[qi]`, so a dragged power line moves every region (Review Focus 2).
- The backtest (`src/engine/backtest.ts`) keeps the published power path as the realised condition (it replays truth); only the forecast default line changes — record this as a `Ruling:` in the ledger.

- [ ] **Step 1: Write the failing tests**

```ts
it('the model power line sums the regions and keeps history', () => {
  const path = modelPowerPath(data, grid, params);
  const q = grid.quarters.indexOf('2028Q2');
  const sum = REGION_IDS.reduce((t, r) => t + regionalCeilingMw(data, r, '2028Q2', params), 0) / 1000;
  expect(path[q]).toBeCloseTo(sum, 6);
  expect(path[grid.quarters.indexOf('2024Q2')]).toBe(cond.powerGw.values[grid.quarters.indexOf('2024Q2')]);
});
it('a power line dragged to zero delays every pending site and produces no NaN', () => {  // Review Focus 2
  const r = runOnePath({ build, params, asOf, start: '2026Q3', theories: shipped,
    conditions: withUserPath(gamesCond, 'powerGw', Object.fromEntries(grid.quarters.map(q => [q, 0])), grid) });
  expect(r.nvidia.every(n => Number.isFinite(n.dataCenter) && n.dataCenter >= 0)).toBe(true);
});
it('a defaulted owner holds no headroom', () => { /* mark oracle defaulted; allocateCeiling; ERCOT sites of others energise no later than with oracle active */ });
// tests/app/url-state.test.ts
it('the power line is draggable and survives a shared link', () => {
  const hash = '#s=' + Buffer.from(JSON.stringify({ v: 1, overrides: { powerGw: { '2028Q1': 1 } }, quarter: '2026Q3' })).toString('base64url');
  expect(decodeState(hash, { start: '2026Q3' }).state.overrides).toEqual({ powerGw: { '2028Q1': 1 } });
});
```

Update `tests/engine/final-review-fixes.test.ts` test "1: locked conditions cannot be overridden by a link" to use another locked condition if one remains (`exportRegime`), else assert `LOCKED_CONDITIONS` is empty and drop the power case — record as a `Ruling:`.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/engine/power-regions.test.ts tests/app/url-state.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `regions.ts`, the `powerModel` option, the worker/run defaults and the unlock; call `allocateCeiling` once per forecast quarter before the clouds layer.
- [ ] **Step 4: Run** — `npx vitest run && npm run engine:baseline && git diff --exit-code data/build/engine-baseline-rules.json`. Expected: PASS; rules reference unchanged.
- [ ] **Step 5: Commit** — `feat(engine): regional power ceiling and model-built power line; power draggable`.

### Task 5: Stranded GPUs in the clouds layer

**Files:**
- Modify: `src/engine/layers/clouds.ts`, `src/engine/types.ts` (`EngineEvent.kind` gains `'stranded'`; `RunResult.power: Record<string, PowerQuarter[]>`), `src/engine/run.ts` (collect `PowerQuarter` rows), `src/app/scene.ts` (`SHOWN_EVENTS` gains `'stranded'`)
- Test: `tests/engine/power-stranding.test.ts`

**Interfaces:**
- Consumes: `energisedMw`, `acceleratorsFor` (Task 3).
- Produces:
  - `usableShare(s: EngineState, cloud: string, p: EngineParams): number` in `clouds.ts` — 1 when `s.power` is undefined or the cloud has no installed accelerators; else `min(1, acceleratorsFor(energisedMw) / installed units from s.ledger.sheets[cloud].chipVintages)`.
  - `interface PowerQuarter { quarter: QuarterKey; contractedMw: number; energisedMw: number; strandedUnits: number }`
  - Memory `stranded:<cloud>` = stranded accelerator units this quarter (Step B's default tests read it).

Rules (games mode): capacity shares weight each cloud's vintage cost × `usableShare`; contracted compute-rent obligations to a cloud are delivered (and paid) only up to `usableShare` × the obligation — the undelivered part is removed from that quarter's obligation and goes back to the lab's uncontracted need; one `'stranded'` event per cloud per quarter when `usableShare < 1`, reason e.g. "400 MW of GPUs idle: 1.2 GW energised of 1.6 GW needed; contracted rent of $0.8B not delivered".

- [ ] **Step 1: Write the failing tests**

```ts
it('a cloud with GPUs but half its power earns half its contracted rent and logs a stranded event', () => {
  const s = gamesState(); halvePower(s, 'coreweave');
  const before = contractedRentDue(s, 'coreweave');
  const out = stepClouds(s, stepDemand(s, cond, params), cond, params);
  expect(out.rentByCloud.coreweave).toBeLessThan(before * 0.55);
  expect(s.memory['stranded:coreweave']).toBeGreaterThan(0);
});
it('total rent paid by labs is unchanged: undelivered contracted rent moves to other clouds', () => { /* Σ rentByCloud equal with and without halvePower, ±1e-6 relative */ });
it('rules mode: usableShare is 1 for every cloud', () => { const s = fresh(); for (const c of CLOUDS) expect(usableShare(s, c, params)).toBe(1); });
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/engine/power-stranding.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** — `npx vitest run && npm run engine:baseline && git diff --exit-code data/build/engine-baseline-rules.json`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(engine): stranded GPUs earn nothing; stranded events`.

### Task 6: Firm response when stuck (wait / on-site gas / non-firm)

**Files:**
- Create: `src/engine/players/power.ts`
- Modify: `src/engine/decide.ts` (`PLAYERS` gains `decidePower` after `decideDebtClouds`), `config/engine-params.json`
- Test: `tests/engine/players/power.test.ts`

**Interfaces:**
- Consumes: `PowerState`, `SiteState`, `usableShare`.
- Produces: `decidePower(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[]` — one `payoff-table` record per cloud with pending MW whose building has arrived (`PowerState.stuckMw[cloud] > 0`), options `Wait`, `Build on-site gas`, `Take a non-firm connection`.
- New params (sourced, labelled): `onsiteGasBuildQuarters` (6; Mughees et al. Table III "1–2 yr"), `onsiteGasCostPerMwQuarter` (USD; source in Task 2 or label assumption), `nonFirmConnectionQuarters` (4; assumption, labelled), `nonFirmCurtailmentShare` (share of non-firm MW cut in quarters when the region's ceiling binds; assumption, labelled), `lambdaPower` (quantal precision, like the other λ).

Utility per option over `decisionHorizonQuarters`: rent from the MW energised earlier (accelerators × rent per accelerator-quarter from the cloud's last rent ÷ usable accelerators) minus its cost (gas: `onsiteGasCostPerMwQuarter` × MW each quarter it runs, booked as an operating-cost flow to `construction-and-power`; non-firm: expected curtailment loss). Chosen option rewrites the site's `energisedQuarter` and `connection`.

- [ ] **Step 1: Write the failing tests**

```ts
it('a cloud stuck for years with costly idle GPUs builds gas; one stuck a quarter waits', () => {
  expect(chosenLabel(stuckCase({ quartersLeft: 16 }))).toBe('Build on-site gas');
  expect(chosenLabel(stuckCase({ quartersLeft: 1 }))).toBe('Wait');
});
it('gas energises the site within onsiteGasBuildQuarters and books its cost', () => { /* site.energisedQuarter ≤ q + 6; flow to construction-and-power next quarters */ });
it('non-firm MW are curtailed only in quarters the region binds', () => { /* energisedMw lower by nonFirmCurtailmentShare × MW when bound */ });
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/engine/players/power.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `decidePower` and wire it in.
- [ ] **Step 4: Run** — `npx vitest run && npm run engine:baseline && git diff --exit-code data/build/engine-baseline-rules.json`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(engine): stuck clouds choose wait, on-site gas or non-firm power`.

### Task 7: Bottleneck theory switch

**Files:**
- Modify: `config/theories.json` (add `bottleneck`, `enabled: false`, `where: "suppliers, power"`, note citing Adner & Kapoor 2010; Hannah & Eisenhardt 2018), `tests/engine/games-config.ts` (all-on config includes it), `src/engine/layers/chips.ts`, `config/engine-params.json` (`bottleneckPremium`, range 0–2, calibrated)
- Test: `tests/engine/bottleneck.test.ts`

**Interfaces:**
- Produces: `bottleneckShareMultiplier(available: number, cap: number, p: EngineParams): number` = `1 + bottleneckPremium × max(0, available − cap) / cap`, capped at `1 + bottleneckPremium`.

Rule: with the switch on and the binding limit `cowos` (or `hbm`), TSMC's (or SK Hynix's) share of chip cost is multiplied by the multiplier that quarter. With `power` binding, no extra price: the power owners' gain is already the rent that moves to energised clouds (Task 5) — record this as a `Ruling:`.

- [ ] **Step 1: Write the failing test** — supplier revenue share rises with the CoWoS shortfall when on; identical to today when off.
- [ ] **Step 2: Run to verify it fails** — `npx vitest run tests/engine/bottleneck.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(engine): bottleneck theory switch for supplier pricing power`.

### Task 8: Canvas — power on cloud cards and the power line

**Files:**
- Modify: `src/app/scene.ts`, `src/app/canvas/render.ts`, `src/app/conditions/panel.ts` (power line now draggable; its hover names the regional model)
- Test: `tests/app/scene.test.ts`, `tests/app/render.test.ts`

**Interfaces:**
- Consumes: `RunResult.power`, `'stranded'` events (Task 5).
- Produces: a cloud card line `Power: 1.2 GW on of 1.6 GW contracted · 200k GPUs idle` (omit the idle part when 0); a stranded cloud gets the existing amber "Stressed" outline when `strandedUnits > 0` for 2+ consecutive quarters. Copy exactly as above; locked visual design otherwise unchanged (main design §6).

- [ ] **Step 1: Write the failing tests** — scene builds the power line text for a fixture run with stranding; stressed state after 2 stranded quarters; no power line in rules-mode runs.
- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/app`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npx vitest run && npm run build`. Expected: PASS; build succeeds.
- [ ] **Step 5: Commit** — `feat(app): power and idle GPUs on cloud cards; power line draggable`.

### Task 9: Calibrate, pattern checks, gate

**Files:**
- Modify: `config/engine-params.json`, `config/theories.json` (by the scripts), `data/build/*.json` (by the scripts), `docs/superpowers/plans/2026-11-30-phase4-midpoint-ledger.md` or a new Step A ledger
- Test: `tests/engine/power-patterns.test.ts`

Pattern checks (each a test against the shipped config, forecast from the latest build date):
- CoreWeave's active ÷ contracted power in the model at the latest data quarter within ±10 percentage points of `power-active-coreweave` ÷ `power-contracted-coreweave`.
- Median modelled delay from building arrival to energisation in PJM and ERCOT within ±2 quarters of `interconnection-duration-<region>`.
- With all pending sites energised instantly (test-only override), stranded units are 0 in every quarter — proves stranding comes only from power.

- [ ] **Step 1: Write the pattern tests**; run them — Expected: whatever fails shows which parameter to calibrate.
- [ ] **Step 2: Calibrate** — `npm run engine:calibrate` (add `bottleneckPremium`, `nonFirmCurtailmentShare`, `ghostDerateNonFirm` to its search if the script lists params), then `npm run engine:ablate && npm run engine:baseline`. Expected: `gate PASSED`.
- [ ] **Step 3: Run everything** — `npx vitest run && npm run data:check-fresh && git diff --exit-code data/build/engine-baseline-rules.json`. Expected: all pass (check-fresh after committing).
- [ ] **Step 4: Ledger** — record gate numbers (held-out games vs rules; NVIDIA revenue, Data Center, hyperscaler capex), kept theories, parameter changes, and every `Ruling:`.
- [ ] **Step 5: Commit and push** — `feat: Step A power — calibrated, gate passed`; `git push -u origin claude/gifted-knuth-kutpla`.

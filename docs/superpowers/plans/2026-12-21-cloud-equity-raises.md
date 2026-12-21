# Cloud Equity Raises Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the four borrowing-funded clouds a fourth way to cover a cash shortfall — issue stock — priced by a
size-scaled share-price drop measured on real raises, and make the lender roll a loan whenever rolling pays it.

**Architecture:** Raises are a sourced manual CSV; Python fits drop = a + b × (amount ÷ market value) per as-of date
into `estimates.json` (next to the investor estimate); the engine reads it through `RestraintInputs`, adds an
`issue-stock` branch to `shortfallGame`, and `finance.ts` carries it out as an `equity` flow from `equity-market`.

**Tech Stack:** Python 3.12 (uv, pytest), TypeScript (tsx, vitest, zod).

**Spec:** `docs/superpowers/specs/2026-12-20-cloud-equity-raises-design.md`

## Global Constraints

- As-of discipline: a raise counts in an estimate only if its `as_known_at` ≤ the as-of date.
- `MIN_EVENTS = 4`; below it the drop is **assumed** −3% flat (Asquith & Mullins 1986), method text says "assumption".
- Slope not measured (|b| < its standard error, or no variation in size) → flat mean of known raises, method text
  "flat: slope not measured".
- Drop capped at 0 from above, floored at −0.5.
- New parameter `equityIssueFeeRate` = 0.02, source "assumption (typical follow-on underwriting spread), cloud
  equity-raise design 2026-12-20"; not in the calibrated list.
- Return window = `investor.py`'s: log return minus S&P 500 log return, close before the event date to close of the
  first trading day after it.
- `peckingOrder` off → issuing costs the fee only.
- Never loosen an existing check. Every ruling goes into the ledger
  (`docs/superpowers/plans/2026-12-19-hyperscaler-restraint-ledger.md`, a new "Equity raises" section).
- Lean: full `npm test` only in Task 5; per-task runs name single test files.

## Review Focus

1. A firm whose shortfall exceeds its market value (or with no market value, e.g. Lambda without book equity): issuing
   must be infeasible, never a huge positive or NaN payoff. → Task 3 test `issue stock infeasible when raise exceeds value`.
2. An as-of date before any raise (backtest origins 2023–25): engine must run on the assumed drop, not throw "estimate
   missing". → Task 2 test `estimate_before_any_raise_is_assumed` and Task 3 test `missing equity estimate uses assumption`.
3. Repeated raises: market value must fall by the drop and rise by the cash each time, never go negative. → Task 4 test
   `market value after two raises`.
4. Credit closed: the lender branch stays infeasible as today; best-response must not resurrect it. → Task 3 test
   `lender best-responds only while credit is open`.
5. A raise and a GPU sale in the same quarter: issuing covers the whole shortfall, so no sale follows. → Task 4 test
   `issue-stock covers the shortfall without a sale or loan`.

---

### Task 1: Raises data and prices

**Files:**
- Create: `data/manual/equity-raises.csv`
- Modify: `config/entities.json` (Nebius: `"ticker": "NBIS"`, `"cik": "0001513845"`), `python/aidm/data/prices.py`
- Test: `python/tests/test_restraint_data.py`

**Interfaces:**
- Produces: CSV columns `entity_id,date,usd,instrument,shares_outstanding,as_known_at,source_url,source_title,retrieved,status,note`
  (`date` = announcement date; `usd` = equity announced that day; `shares_outstanding` = latest
  `dei:EntityCommonStockSharesOutstanding` before `date`, its 10-Q/10-K URL in `note`). Price files
  `data/raw/prices/{oracle,coreweave,nebius}.json` in the existing `{symbol, retrieved, source, closes}` shape.
- `prices.py`: `DEBT_FIRMS = ["oracle", "coreweave", "nebius"]`; `fetch_prices` also writes their closes (no earnings files).

- [ ] **Step 1: Write the failing test** `test_equity_raises_file`: the CSV loads; ≥ 6 rows; every row has
  `entity_id` in {oracle, coreweave, nebius}, `usd > 0`, `shares_outstanding > 0`, `as_known_at == date`, a
  `source_url` on `www.sec.gov`; Oracle has rows dated 2026-02-02, 2026-06-23, 2026-11-02; no row for Nebius 2025-07-03;
  and `data/raw/prices/{oracle,coreweave,nebius}.json` each have closes covering every row's date.
- [ ] **Step 2: Run** `cd python && uv run pytest -q tests/test_restraint_data.py -k equity` → FAIL (file missing).
- [ ] **Step 3: Fill the CSV** from the 424B5 filings listed in the spec's table. Read each filing: CoreWeave 2026-12-07
  counts only if it raises cash for CoreWeave (else omit and record why); Oracle's Feb row combines the preferred
  (depositary shares × offer price) and the $20B program; take the announcement date from a same-day or earlier 8-K /
  press release if one exists. Add Nebius ticker/CIK, extend `fetch_prices`, run `npm run data:fetch-prices`.
- [ ] **Step 4: Run** the test again → PASS.
- [ ] **Step 5: Commit** `data: cloud equity raises (SEC 424B5) and Oracle/CoreWeave/Nebius prices`.

### Task 2: The equity-drop estimate

**Files:**
- Create: `python/aidm/estimates/equity.py`
- Modify: `python/aidm/estimates/restraint.py` (output key `"equity"`), `src/engine/estimates.ts` (schema + accessor)
- Test: `python/tests/test_restraint_estimates.py`, `tests/engine/estimates.test.ts`

**Interfaces:**
- Produces (Python): `events_for(raises: list[dict], closes: dict[str, dict[str, float]], index: dict[str, float]) -> list[dict]`
  returning `{date, firm, size, ar}` with `size = usd / (shares_outstanding × close before date)`;
  `estimate(events: list[dict], as_of: str) -> dict` returning `{a, b, aSe, bSe, events, method}` (`aSe`/`bSe` None
  when not measured). `restraint_estimates(...)` output gains `"equity": {asOf: estimate}`.
- Produces (TS): in `EstimatesSchema`, `equity: z.record(z.string(), z.object({ a: z.number(), b: z.number(),
  aSe: z.number().nullable(), bSe: z.number().nullable(), events: z.number(), method: z.string() })).optional()`;
  type `EquityEstimate = NonNullable<Estimates['equity']>[string]`; constant `ASSUMED_EQUITY_DROP: EquityEstimate =
  { a: -0.03, b: 0, aSe: null, bSe: null, events: 0, method: 'assumption: −3% (Asquith & Mullins 1986)' }`.

- [ ] **Step 1: Write the failing tests**
  - `estimate_before_any_raise_is_assumed`: `estimate([...], "2024-12-31")` with all events later → `a == -0.03`,
    `b == 0`, `"assumption" in method`, `events == 0`.
  - `estimate_flat_when_slope_unmeasured`: 4 events, all `size = 0.05`, `ar` = −0.02, −0.04, −0.06, −0.08 →
    `a ≈ -0.05`, `b == 0`, `method.startswith("flat")`.
  - `estimate_scaled`: 5 events `ar = -0.02 - 0.5 * size` for sizes 0.01, 0.03, 0.05, 0.08, 0.12 → `a ≈ -0.02`,
    `b ≈ -0.5` (abs tol 1e-9), `bSe` not None.
  - `events_for_window`: one raise, closes such that the firm rises 1% and the index 3% from the close before to the
    close after → `ar ≈ log(1.01) - log(1.03)`.
  - TS `estimates.test.ts`: the committed `data/build/estimates.json` parses with the new schema and its latest as-of
    has an `equity` entry with `events ≥ 6`.
- [ ] **Step 2: Run** `cd python && uv run pytest -q tests/test_restraint_estimates.py -k "estimate_ or events_for_window"` → FAIL.
- [ ] **Step 3: Implement** `equity.py` (least squares as in `investor.estimate`, no `LAST_EVENTS` cut: all known
  raises pooled), wire into `restraint_estimates` (read the CSV with the csv module, closes via the existing `closes`
  helper), schema + `ASSUMED_EQUITY_DROP` in `estimates.ts`; `RestraintInputs` (in `players/restraint.ts`) gains
  `equity?: EquityEstimate`, filled in `init.ts` from `data.estimates?.equity?.[data.asOf]`.
- [ ] **Step 4: Run** `npm run data:build`, then the Python tests above and `npx vitest run tests/engine/estimates.test.ts` → PASS.
  Record a, b, their standard errors and the method at the latest as-of in the ledger.
- [ ] **Step 5: Commit** `estimates: equity-raise drop scaled by raise size (pooled, as-of)`.

### Task 3: The issue-stock choice and the lender fix

**Files:**
- Modify: `src/engine/players/debt-clouds.ts`, `src/engine/init.ts` (plan type), `config/engine-params.json`
- Test: create `tests/engine/equity-raises.test.ts`

**Interfaces:**
- Consumes: `EquityEstimate`, `ASSUMED_EQUITY_DROP` (Task 2); `s.restraint?.equity`.
- Produces: `SHORTFALL = ['refinance', 'sell-gpus', 'issue-stock', 'default']`; plan type
  `shortfall: Record<string, 'refinance' | 'sell-gpus' | 'issue-stock' | 'default'>`;
  `equityDrop(est: EquityEstimate | undefined, size: number): number` (est absent → `ASSUMED_EQUITY_DROP`; result
  clamped to [−0.5, 0]); `DebtCloudContext` gains `equityEstimate?: EquityEstimate`; `shortfallGame` tree gains child
  `{ id: 'issue-stock', label: 'Issue stock', payoffs: { [id]: payoff, lender: 0 } }`, `infeasible` with note
  "Raise would exceed the firm's market value" when `ctx.equityValue <= short` or not finite.
- Payoff: `drop × ctx.equityValue − equityIssueFeeRate × short`, with `drop = theoryOn(th,'peckingOrder') ?
  equityDrop(ctx.equityEstimate, short / ctx.equityValue) : 0`.
- Lender: the `refinance` node's lender choice is a best response — the child with the higher lender payoff gets
  probability 1 (roll only if `lenderRoll > 0` and credit is open; ties → refuse). Implement inside `shortfallGame` by
  resolving the lender node before `solveTree` (replace it with its chosen child's payoffs, keeping both children in the
  record with `prob` 1/0); the firm's choice keeps `lambdaDebtCloud`.

- [ ] **Step 1: Write the failing tests** in `tests/engine/equity-raises.test.ts` (build a `DebtCloudContext` literal
  with `equityValue: 100e9`, `short = 5e9`, credit open):
  - `equityDrop scales and clamps`: est `{a:-0.02,b:-0.5,...}` → `equityDrop(est, 0.1) ≈ -0.07`; `equityDrop(est, 2) == -0.5`;
    est `{a:0.05,b:0}` → `0`; `equityDrop(undefined, 0.1) == -0.03`.
  - `issue stock payoff`: peckingOrder on, est as above → issue-stock payoff ≈ `-0.045 × 100e9 - 0.02 × 5e9`.
  - `pecking order off costs only the fee`: payoff ≈ `-0.02 × 5e9`.
  - `issue stock infeasible when raise exceeds value`: `equityValue: 4e9` → child has `infeasible: true`; also for
    `equityValue: NaN`.
  - `missing equity estimate uses assumption`: `equityEstimate` undefined → payoff uses −3%.
  - `lender best-responds`: the 2029Q2 Oracle case from the ledger (short 2.8e9, lenderRoll > 0) → roll child `prob`
    1; refinance payoff to the firm equals the roll payoff.
  - `lender best-responds only while credit is open`: `creditOpen: false` → roll stays infeasible, refinance payoff = failed.
- [ ] **Step 2: Run** `npx vitest run tests/engine/equity-raises.test.ts` → FAIL.
- [ ] **Step 3: Implement** as in Interfaces; add `equityIssueFeeRate` to `engine-params.json` (unit "fraction of
  amount raised", min 0, max 0.1); `debtCloudContext` reads `s.restraint?.equity`. Decision reason for the new choice:
  "Issue stock to cover an expected $XB shortfall (shares expected to fall Y%)".
- [ ] **Step 4: Run** the test file and `npx vitest run tests/engine/review-fixes.test.ts` → new tests PASS; record the
  Oracle check's count (do not change the check).
- [ ] **Step 5: Commit** `debt clouds: issue-stock choice priced by the measured drop; lender best-responds`.

### Task 4: Carrying out a raise

**Files:**
- Modify: `src/engine/layers/finance.ts`
- Test: `tests/engine/equity-raises.test.ts`

**Interfaces:**
- Consumes: plan action `'issue-stock'`, `equityDrop` (Task 3).
- Produces: in the shortfall loop, for `issue-stock`: flow `{ from: 'equity-market', to: payerId, amountUsd: short,
  kind: 'equity', label: 'Issues stock' }`; event `{ kind: 'equity-raise', reason: "Issued $XB of stock to meet payments
  due; shares fell Y% (measured on N raises | assumed)" }`; `s.memory['float:<id>']` (or `equity:<id>` where no float)
  set to `value × (1 + drop) + short`, floored at 0, where `drop = theoryOn(theories, 'peckingOrder') ?
  equityDrop(s.restraint?.equity, short / value) : 0` (same rule as the game's payoff). Exported helper `afterRaise(value: number, drop: number, amount:
  number): number`.

- [ ] **Step 1: Write the failing tests**
  - `market value after two raises`: `afterRaise(afterRaise(100e9, -0.05, 5e9), -0.06, 5e9) ≈ (100e9×0.95+5e9)×0.94+5e9`;
    `afterRaise(1e9, -0.5, 0) == 0.5e9`; never negative.
  - `issue-stock covers the shortfall without a sale or loan`: run `stepFinance` on a state with `plan.shortfall.oracle =
    'issue-stock'` and a known shortfall (pattern from `tests/engine/finance.test.ts`) → one `equity` flow from
    `equity-market` of the shortfall, one `equity-raise` event, no `asset-sale` or `loan-draw` event for Oracle.
- [ ] **Step 2: Run** `npx vitest run tests/engine/equity-raises.test.ts` → the new tests FAIL.
- [ ] **Step 3: Implement** the branch before the `sell-gpus` branch; `issue-stock` then `continue`s.
- [ ] **Step 4: Run** the test file and `npx vitest run tests/engine/finance.test.ts` → PASS.
- [ ] **Step 5: Commit** `finance: carry out equity raises; market value falls by the drop`.

### Task 5: Recalibrate and check

**Files:**
- Modify (generated): `config/engine-params.json`, `config/theories.json`, `data/build/*.json`; ledger.

- [ ] **Step 1:** `npm run engine:ablate` (background; wait for the finish notice), then `npm run engine:baseline`.
  Record kept theories, refit fit/held-out, gate result.
- [ ] **Step 2:** Full `npm test`. Expected: all pass. If a check fails, find its root cause (systematic-debugging); do
  not loosen it. Record the Oracle check's count and how many equity raises each cloud makes in the shipped baseline
  and with every theory on.
- [ ] **Step 3:** Ledger: "Equity raises" section with every ruling, the estimate (a, b, SEs, method), before/after
  counts; update the "To do" list so restraint Task 10 continues at step 3 (ABC).
- [ ] **Step 4: Commit and push** `restraint: equity raises and lender fix; recalibrated`.

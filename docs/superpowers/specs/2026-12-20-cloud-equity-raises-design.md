# Cloud equity raises — design (2026-12-20)

## Intent

The four borrowing-funded clouds (Oracle, CoreWeave, Nebius, Lambda) can today cover a cash shortfall only by
refinancing, selling GPUs or defaulting. In reality, issuing stock is a major way they fund AI infrastructure: Oracle
alone raised equity three times in 2026. The owner wants a fourth choice, **issue stock**, whose cost is the share-price
drop investors actually inflicted on past raises, so the forecast shows when these firms turn to equity and what it
costs existing shareholders.

Found while doing restraint Task 10: with every theory on, Oracle sells GPUs in 7 of 18 forecast quarters (Vitest check
"Oracle does not sell GPUs every quarter", limit < 6). Part of the cause is the missing equity route; the other part is
the lender flaw below. Both are fixed here, before the Task 10 ABC run.

## Goals

1. A fourth shortfall choice, **issue stock**, for all four borrowing-funded clouds.
2. Its cost to existing owners = the announcement share-price drop, **scaled by the size of the raise relative to the
   firm's market value**, measured on real raises (owner's choice of approach), plus an issuance fee.
3. The drop lowers the firm's market value, so a later raise is relatively larger and costs more.
4. Each raise appears in the forecast as an `equity-raise` event with its size and measured drop.
5. Fix the lender: a lender who clearly gains from rolling a loan rolls it.
6. Re-run ablation and the baseline; Vitest green without loosening any check; then the Task 10 ABC run.

## Non-goals

- Hyperscalers issuing stock (they fund from cash flow and debt).
- A drop that depends on investor mood or AI warning signs (approach 3, below): seven raises cannot measure it. Can be
  layered on later.
- Separate treatment of convertibles, preferred stock and at-the-market programs: all count as equity raises.
- Buybacks, dividends, firm-specific drop estimates.

## Anti-goals (would make this a failure even if it works)

- A drop presented as measured when it is assumed. Every figure says which it is.
- Any raise used in an estimate before the date it was known (as-of discipline, as everywhere in the model).
- Passing the Oracle check by loosening it or by tuning the equity cost until it passes.

## Approaches considered

1. **Flat drop**: every raise costs the pooled average (about −5% on the announcement day). Simple and on the data, but
   a $10B raise for Oracle costs the same share as $1B for Nebius.
2. **Scaled with size (chosen by the owner)**: drop = a + b × (amount raised ÷ market value before the announcement),
   fitted on the pooled raises; falls back to the flat mean when the slope cannot be measured. Chosen because the
   forecast's raises in 2029–30 are large, and size is measurable from filings and prices.
3. **Investor mood**: larger drops when AI warning signs are high. Not measurable from seven raises; would be an
   assumption.

## Data: the raises

From each firm's SEC prospectus supplements (form 424B5) and share prices from the Yahoo Finance chart API (already
used, `python/aidm/data/prices.py`). Found so far (day-one return net of the S&P 500, close before to close of the day):

| Firm | Filed | What | Day-one net |
|---|---|---|---|
| Oracle | 2026-02-02 | 100M depositary shares of mandatory convertible preferred, plus (02-03) an at-the-market program up to $20B | −3.3% |
| Oracle | 2026-06-23 | at-the-market program supplement, up to $20B | −4.2% |
| Oracle | 2026-11-02 | $10B common stock | −8.3% |
| CoreWeave | 2026-09-17 | at-the-market program, up to 35M shares | −5.3% |
| CoreWeave | 2026-12-07 | 7M shares plus 50M warrants (read the filing: exclude if not a cash raise) | −4.6% |
| Nebius | 2025-09-10 | $1B ordinary shares (with convertible notes; two days after the Microsoft deal) | −2.7% |
| Nebius | 2025-11-12 | at-the-market program, 25M shares | −7.8% |

Excluded: Nebius 2025-07-03 (resale by noteholders, no cash to Nebius); CoreWeave 2025-09-26 (Core Scientific merger
shares). Lambda is private: no raises; it uses the pooled estimate.

Rules (builder may refine, and must record each ruling in the ledger):
- **Event date** = first public announcement (press release or 8-K if earlier than the 424B5), else the filing date.
- **Size** = equity announced that day in USD (program capacity for at-the-market programs; shares × prior close where
  only a share count is given). Oracle's Feb event combines the preferred and the $20B program filed a day apart.
- **Market value** = shares outstanding (SEC `dei:EntityCommonStockSharesOutstanding`, latest known) × prior close.
- **Return window** = the existing investor event study's convention (`python/aidm/estimates/investor.py`): log return
  minus the S&P 500's, close before the announcement to close the trading day after. (The table above used the day only;
  numbers will move a little.)
- Stored as a sourced data file, one row per raise with the filing's accession number, known-by date = event date.

## The estimate

New `python/aidm/estimates/equity.py`, modelled on `investor.py`: least-squares fit of abnormal return on relative size
over all pooled raises known at the as-of date. Output per as-of date: intercept a, slope b, standard errors, number of
events, method text.

- Fewer than 4 raises known (`MIN_EVENTS`, as in `investor.py`): **assumed** drop of −3% flat (seasoned equity offering
  announcement returns average about −3%; Asquith & Mullins 1986), labelled "assumption". This covers every backtest
  origin before late 2025; no borrowing-funded cloud ran short of cash in 2023–25, so it does not touch the fit.
- Slope not measured (|b| below its standard error, or no variation in size): flat mean of the known raises, labelled
  "flat: slope not measured".
- The drop is capped at 0 from above (a raise never raises the price in the model) and floored at −50% (builder's
  call, documented).

## The model

In `shortfallGame` (`src/engine/players/debt-clouds.ts`), a fourth branch **Issue stock** beside Refinance, Sell GPUs
and Default:

- **Payoff to existing owners** = drop(size) × market value − fee × amount, where amount = the shortfall, drop(size)
  comes from the estimate (negative) and fee = a new parameter `equityIssueFeeRate`, 0.02 (assumption: typical
  underwriting spread on follow-on offerings).
- **Market value** = the context's `equityValue` (float where reported, else book equity, as today).
- **Feasible** while the firm's market value is above the shortfall (cannot sell more than the company is worth) and
  the firm is listed. Lambda, private, can raise as long as its book equity exceeds the shortfall (builder's call:
  stands in for private rounds).
- **Pecking order**: with `peckingOrder` on, the measured drop applies (the drop *is* the pecking-order cost, Myers &
  Majluf 1984). With it off, issuing costs the fee only. This keeps the theory switchable and ablatable.
- **After a raise**: cash rises by the amount (new `equity` flow, investors → firm, kind `equity` as already used for
  venture rounds); market value becomes value × (1 + drop) + amount, so the next raise is dearer.
- **Event**: `equity-raise`, reason e.g. "2029Q2 Oracle: issues $2.8B of stock to cover a shortfall; shares fall 4%
  (measured on 7 raises)" or "... (assumed)".
- `finance.ts` carries out `issue-stock` alongside `sell-gpus` and `refinance`; the plan type gains the new action.

**What to expect.** The fitted intercept (the drop at a near-zero raise) is likely a few percent, and it applies to the
whole market value. So a small shortfall is far cheaper to cover by borrowing or selling a few GPUs, and firms issue
stock mainly for large shortfalls, in line with the real raises ($1B–$25B at a time). The amount raised equals the
shortfall (as for the other choices); raising more than needed is not modelled.

## The lender fix (builder's call, recorded for the owner)

Today the lender's roll-or-refuse choice uses the same noise as the firm's choice, scaled by the shortfall. A lender
earning +$0.55B by rolling a $2.8B shortfall rolls only 53% of the time, so the firm expects default about half the time
it asks, and refinancing looks catastrophic. Fix: **the lender best-responds** — it rolls whenever its expected payoff
from rolling beats refusing (and credit is open). The firm's own choice stays noisy as today. No new parameter, nothing
to fit, and lenders' behaviour matches what a lender earning a positive expected return does.

## Testing

- Unit: estimate (assumed / flat / scaled paths, as-of cut-off); `shortfallGame` with the new branch (payoffs, pecking
  order off = fee only, infeasible when the raise exceeds market value); lender best-response; market value update.
- The Oracle check is run as is. Whatever it shows after the change is reported honestly.
- Then `npm run engine:ablate`, `npm run engine:baseline`, full `npm test`, then `npm run engine:abc` (Task 10 step 3).

## Left to the builder

File layout of the raises data and fetch code; exact announcement dates; whether CoreWeave 2026-12-07 counts; the
−50% floor; text of the event reason; how the as-of view exposes the estimate to the engine (follow `investor.py`'s
path through `build_estimates`).

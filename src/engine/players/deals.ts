// New deals and announced-deal realisation (spec §8.4, owner decision 2026-11-28).
// - New deals in forecast quarters, three types: a compute lease when a lab's compute need over the next 4 quarters
//   exceeds its contracts; a GPU-backed loan when a debt-funded cloud cannot fund the capex it wants; an equity record
//   for each NVIDIA customer stake (Task 9). Every eligible counterparty offers at its reservation terms; the second-best
//   offer is the borrower's walk-away (competition); terms split the gains by Nash bargaining with the borrower's power
//   = its share of the two sides' cash. Loan spreads are clamped to the range of real loans; lease and loan lengths to
//   the range of real deals of the same type.
// - Realisation: a deal still only announced (not signed or active) is scaled by the median realised/announced ratio of
//   its type over the public cases known at asOf (types with fewer than 3 cases use the pooled median), capped at 1 so
//   expansions — announced as their own deals — are not counted twice (Kahneman & Lovallo reference class). With
//   signalling on, a further signalDiscount applies when the announcer raised capital within 2 quarters (Spence).
import type { AsOfData, DealView } from '../asof';
import { addQuarters } from '../../data/quarters';
import type { QuarterKey } from '../../data/schema';
import { parseTermQuarters, scheduleObligations } from '../contracts';
import { makeRecord, theoryOn } from '../decisions';
import { nashBargain } from '../games';
import type { EngineState } from '../init';
import { CLOUDS, DEBT_FUNDED } from '../layers/clouds';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';

export const LEASE_KIND = 'compute-lease';
/** Model loans come from the aggregate lender: there is no lender-specific data to choose among named lenders. */
export const AGGREGATE_LENDER = 'private-credit-other';
const MIN_CASES = 3;
const LOOKAHEAD = 4;
const GAP_THRESHOLD = 0.1; // a gap under 10% of need is left to the spot market
const SIGNAL_QUARTERS = 2;
const PCT = 100;
const QUARTERS_PER_YEAR = 4;
const SPOT_PRICE = 1; // uncontracted compute is rented at list price

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length / 2;
  return s.length === 0 ? NaN : s.length % 2 ? s[Math.floor(m)] : (s[m - 1] + s[m]) / 2;
};
const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;
const quarterStart = (q: QuarterKey) => `${q.slice(0, 4)}-${String((Number(q[5]) - 1) * 3 + 1).padStart(2, '0')}-01`;
const quarterEnd = (q: QuarterKey) => ({ 1: `${q.slice(0, 4)}-03-31`, 2: `${q.slice(0, 4)}-06-30`, 3: `${q.slice(0, 4)}-09-30`, 4: `${q.slice(0, 4)}-12-31` })[Number(q[5]) as 1 | 2 | 3 | 4];

const NOT_SCALED: readonly string[] = ['loan', 'spv-financing'];

/** Realisation rates by deal type from cases known at asOf, and the factor for each still-announced deal. */
export function realisationFactors(view: AsOfData, th: Theories, p: EngineParams): { rates: Record<string, number>; factors: Record<string, number> } {
  const byType: Record<string, number[]> = {};
  const ids = new Set(view.deals.flatMap(d => d.types));
  for (const t of [...ids, 'equity', 'capacity-guarantee', 'compute-lease', 'chip-purchase', 'loan']) byType[t] ??= [];
  const pooled: number[] = [];
  for (const t of Object.keys(byType)) {
    const pts = view.series(`realisation-${t}`).map(x => x.value);
    byType[t].push(...pts); pooled.push(...pts);
  }
  const pooledRate = pooled.length ? median(pooled) : 1;
  const rates = Object.fromEntries(Object.entries(byType).map(([t, xs]) => [t, xs.length >= MIN_CASES ? median(xs) : pooledRate]));
  const factors: Record<string, number> = {};
  if (!theoryOn(th, 'referenceClass')) return { rates, factors };
  for (const d of view.deals) {
    if (d.statusAsOf !== 'announced' || d.types.length === 0) continue;
    // Loans are not scaled: a signed facility is drawn as scheduled, and the realisation rates measure delivered
    // compute, chips and equity — scaling a loan would leave its draws and repayments inconsistent.
    if (NOT_SCALED.includes(d.types[0])) continue;
    let f = Math.min(1, rates[d.types[0]] ?? pooledRate);
    if (theoryOn(th, 'signalling')) {
      const from = dateQuarter(d.announced), to = addQuarters(from, SIGNAL_QUARTERS);
      const raised = view.deals.some(x => x.id !== d.id && x.types.includes('equity') && d.payers.some(a => x.payees.includes(a))
        && dateQuarter(x.announced) >= from && dateQuarter(x.announced) <= to);
      if (raised) f *= 1 - param(p, 'signalDiscount');
    }
    factors[d.id] = f;
  }
  return { rates, factors };
}

/** [min, max] spread over the floating base rate (percentage points) of real loans stated as "SOFR + x%". */
export function realLoanSpreadRange(deals: readonly DealView[], p: EngineParams): [number, number] {
  const spreads = deals.filter(d => ['loan', 'spv-financing'].includes(d.types[0]) && !d.termsHidden && !d.modelCreated)
    .flatMap(d => [...(d.terms.rate ?? '').matchAll(/SOFR\s*\+\s*(\d+(?:\.\d+)?)/gi)].map(m => Number(m[1])));
  const fallback = param(p, 'newLoanRateSpreadOverRiskFree');
  return spreads.length ? [Math.min(...spreads), Math.max(...spreads)] : [fallback, fallback];
}

/** Lengths (quarters) of real deals of a type, from start/end dates or the stated maturity. */
function realLengths(deals: readonly DealView[], type: string): number[] {
  return deals.filter(d => d.types[0] === type && !d.modelCreated).flatMap(d => {
    if (d.end && (d.start ?? d.announced)) {
      const a = dateQuarter(d.start ?? d.announced), b = dateQuarter(d.end);
      const n = (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * QUARTERS_PER_YEAR + Number(b[5]) - Number(a[5]) + 1;
      return n > 0 ? [n] : [];
    }
    const n = d.termsHidden ? undefined : parseTermQuarters(d.terms.maturity);
    return n ? [n] : [];
  });
}

export interface LeaseTerms { price: number; agree: boolean; surplus: number; labOutside: number; cloudOutside: number; labShare: number; cloudShare: number }

/** A lab buying compute worth `value` per $ of list rent; clouds offer at their reservation prices (cost per $). */
export function bargainLease(x: { value: number; offers: number[]; labCash: number; cloudCash: number }): LeaseTerms {
  const [r1, r2] = [...x.offers].sort((a, b) => a - b);
  const surplus = x.value - r1;
  // The lab's walk-away: the second-best offer at its reservation price, or the spot market at list price.
  const labOutside = Math.max(0, x.value - SPOT_PRICE, r2 !== undefined ? x.value - r2 : 0);
  const power = x.labCash + x.cloudCash > 0 ? Math.max(0, x.labCash) / (Math.max(0, x.labCash) + Math.max(0, x.cloudCash)) : 0.5;
  // Competing offers at the same price leave nothing to split: the lab takes it all at the best offer.
  const tied = surplus > 0 && surplus <= labOutside;
  const b = tied ? { a: surplus, b: 0, agree: true } : nashBargain(surplus, labOutside, 0, power);
  return { price: x.value - b.a, agree: b.agree, surplus, labOutside, cloudOutside: 0, labShare: b.a, cloudShare: b.b };
}

export interface LoanTerms { spread: number; agree: boolean; surplus: number; borrowerOutside: number; borrowerShare: number; lenderShare: number }

/** A borrower who would pay up to `maxSpread` (its rescue-loan spread); lenders offer at their reservation spreads. */
export function bargainLoan(x: { maxSpread: number; reservations: number[]; borrowerCash: number; lenderCash: number; range: [number, number] }): LoanTerms {
  const [r1, r2] = [...x.reservations].sort((a, b) => a - b);
  const surplus = x.maxSpread - r1;
  const borrowerOutside = r2 !== undefined ? Math.max(0, x.maxSpread - r2) : 0;
  const total = Math.max(0, x.borrowerCash) + Math.max(0, x.lenderCash);
  const tied = surplus > 0 && surplus <= borrowerOutside; // competing lenders at the same spread: the borrower takes it all
  const b = tied ? { a: surplus, b: 0, agree: true } : nashBargain(surplus, borrowerOutside, 0, total > 0 ? Math.max(0, x.borrowerCash) / total : 0.5);
  const spread = Math.min(x.range[1], Math.max(x.range[0], x.maxSpread - b.a));
  return { spread, agree: b.agree, surplus, borrowerOutside, borrowerShare: b.a, lenderShare: b.b };
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

function addDeal(s: EngineState, p: EngineParams, d: DealView): void {
  s.plan.newDeals.push(d);
  s.modelDeals.push(d);
  s.deals[d.id] = d;
  const now = s.grid.quarters[s.q];
  s.obligations.push(...scheduleObligations([d], s.grid, p).filter(o => o.quarter >= now));
}

function modelDeal(id: string, name: string, type: DealView['types'][number], payer: string, payee: string, q: QuarterKey, n: number,
  hardMinimumUsd: number | undefined, terms: Partial<DealView['terms']>): DealView {
  return { id, name, payers: [payer], payees: [payee], guarantors: [], types: [type], announced: quarterStart(q), start: quarterStart(q),
    end: quarterEnd(addQuarters(q, n - 1)), values: hardMinimumUsd !== undefined ? { hardMinimumUsd } : {},
    terms: { recourse: 'unknown', takeOrPay: 'unknown', hellOrHighWater: 'unknown', ...terms },
    statusHistory: [{ date: quarterStart(q), asKnownAt: quarterStart(q), status: 'active' }], sources: [], statusAsOf: 'active', modelCreated: true };
}

export function decideDeals(s: EngineState, c: Conditions, p: EngineParams, _th: Theories): DecisionRecord[] {
  s.plan.newDeals = [];
  const q = s.grid.quarters[s.q];
  const out: DecisionRecord[] = [];
  const known = Object.values(s.deals);
  const clamp = (n: number, xs: number[]) => (xs.length ? Math.min(Math.max(...xs), Math.max(Math.min(...xs), n)) : n);
  const rf = c.riskFree.values[s.q], spread = c.creditSpread.values[s.q];
  const cash = (id: string) => s.ledger.sheets[id]?.cash ?? 0;
  const operating = (id: string) => s.active[id] !== false && !s.defaulted[id];

  // 1. Compute leases for labs short of contracted compute.
  const leaseLengths = realLengths(known, LEASE_KIND);
  const n = Math.round(clamp(param(p, 'defaultContractQuarters'), leaseLengths));
  const value = (1 - param(p, 'labOperatingCostRatio')) / param(p, 'computeCostShare');
  const reservation = (cloud: string) => param(p, 'cloudOperatingCostRatio') + param(p, 'capexPerQuarterlyRentUsd') / param(p, 'gpuAccountingLifeQuarters')
    + ((DEBT_FUNDED as readonly string[]).includes(cloud) ? ((rf + spread + param(p, 'newLoanRateSpreadOverRiskFree')) / PCT / QUARTERS_PER_YEAR) * param(p, 'capexPerQuarterlyRentUsd') : 0);
  const ahead = new Set(Array.from({ length: LOOKAHEAD }, (_, k) => addQuarters(q, k)));
  // Spare capacity: rent already contracted to the cloud over the look-ahead relative to its last AI capex. Clouds at
  // the same reservation price are tied; the one with the most spare capacity offers first (not the first in the list).
  const load = (cl: string) => {
    const capex = s.memory[`aicapex:${cl}`] ?? 0;
    const inflow = s.obligations.filter(o => o.payee === cl && o.kind === 'compute-rent' && ahead.has(o.quarter)).reduce((t, o) => t + o.amountUsd, 0) / LOOKAHEAD;
    return capex > 0 ? inflow / capex : Infinity;
  };
  for (const lab of Object.keys(s.market.labShares)) {
    if (!operating(lab)) continue;
    const need = (s.memory[`rev:${lab}`] ?? 0) * param(p, 'computeCostShare');
    const contracted = s.obligations.filter(o => o.payer === lab && o.kind === 'compute-rent' && ahead.has(o.quarter)).reduce((t, o) => t + o.amountUsd, 0) / LOOKAHEAD;
    const gap = need - contracted;
    if (need <= 0 || gap <= GAP_THRESHOLD * need) continue;
    const offers = CLOUDS.filter(operating).map(cl => ({ cl, r: reservation(cl), l: load(cl) })).sort((a, b) => a.r - b.r || (a.l === b.l ? 0 : a.l - b.l));
    if (offers.length === 0) continue;
    const t = bargainLease({ value, offers: offers.slice(0, 2).map(o => o.r), labCash: cash(lab), cloudCash: cash(offers[0].cl) });
    if (!t.agree) continue;
    const perQuarter = gap * t.price;
    const d = modelDeal(`model:lease:${lab}:${offers[0].cl}:${q}`, `${lab} compute lease with ${offers[0].cl} (model)`, LEASE_KIND, lab, offers[0].cl, q, n,
      perQuarter * n, { takeOrPay: 'yes', maturity: `${n / QUARTERS_PER_YEAR} years` });
    addDeal(s, p, d);
    out.push(makeRecord({ quarter: q, playerId: lab, game: 'bargaining', lambda: 1,
      options: [{ label: 'Sign lease', utility: t.labShare, parts: { surplus: t.surplus, labOutside: t.labOutside, cloudOutside: t.cloudOutside, labShare: t.labShare, cloudShare: t.cloudShare, price: t.price } }],
      question: `New compute lease for ${lab}?`,
      reason: () => `Signs ${fmtB(perQuarter)} a quarter for ${n} quarters with ${offers[0].cl} at ${(t.price * 100).toFixed(0)}% of list price (`
        + `${offers.length > 1 ? `${offers[1].cl}'s offer` : 'the spot market'} was the walk-away); compute need ${fmtB(need)} vs ${fmtB(contracted)} contracted a quarter` }));
  }

  // 2. GPU-backed loans for debt-funded clouds that could not fund the capex they wanted. There is no lender-specific
  // data, so the loan comes from the aggregate private-credit lender at its reservation spread (the market credit
  // spread), bargained one-to-one. When the financial accelerator already set the cloud's credit limit (plan.creditCapacity),
  // the capex it could not fund is beyond what lenders will extend, so no model loan is made.
  const creditOpen = spread <= param(p, 'maxLendingCreditSpread');
  const range = realLoanSpreadRange(known, p);
  const lender = AGGREGATE_LENDER;
  const loanLength = Math.round(clamp(param(p, 'defaultLoanTermQuarters'), realLengths(known, 'loan')));
  for (const cloud of DEBT_FUNDED) {
    const short = s.memory[`unfunded:${cloud}`] ?? 0;
    if (!operating(cloud) || !operating(lender) || !s.ledger.sheets[lender] || !creditOpen || short <= 0) continue;
    if (s.plan.creditCapacity[cloud] !== undefined) continue;
    const principal = short * QUARTERS_PER_YEAR;
    const t = bargainLoan({ maxSpread: spread + param(p, 'newLoanRateSpreadOverRiskFree'), reservations: [spread],
      borrowerCash: cash(cloud), lenderCash: cash(lender), range });
    if (!t.agree) continue;
    const d = modelDeal(`model:loan:${cloud}:${lender}:${q}`, `${cloud} GPU-backed loan from ${lender} (model)`, 'loan', lender, cloud, q, loanLength,
      principal, { recourse: 'recourse', collateral: 'GPUs', rate: `${(rf + t.spread).toFixed(3)}%` });
    addDeal(s, p, d);
    s.memory[`unfunded:${cloud}`] = 0;
    out.push(makeRecord({ quarter: q, playerId: cloud, game: 'bargaining', lambda: 1,
      options: [{ label: 'Borrow', utility: t.borrowerShare, parts: { surplus: t.surplus, borrowerOutside: t.borrowerOutside, borrowerShare: t.borrowerShare, lenderShare: t.lenderShare, spread: t.spread } }],
      question: `New GPU-backed loan for ${cloud}?`,
      reason: () => `Borrows ${fmtB(principal)} for ${loanLength} quarters from ${lender} (all other private credit; no lender-specific data) at risk-free + ${t.spread.toFixed(2)} points (real loans ${range[0]}–${range[1]})` }));
  }

  // 3. NVIDIA's customer stakes this quarter, kept as equity deal records (the cash moves in the finance layer).
  for (const inv of s.plan.nvidia.investments) {
    const d = modelDeal(`model:equity:nvidia:${inv.customer}:${q}`, `NVIDIA stake in ${inv.customer} (model)`, 'equity', 'nvidia', inv.customer, q, 1, undefined, {});
    d.values = { estimateUsd: inv.usd };
    s.plan.newDeals.push(d); s.modelDeals.push(d); s.deals[d.id] = d;
  }
  return out;
}

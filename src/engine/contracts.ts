// Scheduled obligations from known deals. Only `hardMinimumUsd` creates obligations: ceilings, conditional amounts and
// estimates are never scheduled, and value fields are never added together.
//
// Rules (Phase 2):
// - The deal's kind is its FIRST listed type. compute-lease and chip-purchase are spread straight-line (or growing by the
//   same amount each quarter when `terms.ramp` is 'linear'); equity is one
//   payment; loan and spv-financing (an SPV's bonds or loans; an SPV equity tranche is typed `equity` first) are a draw,
//   fixed-rate interest and a bullet principal repayment. Guarantees, buyer-of-last-resort and other types are
//   contingent or unmodelled here and produce nothing (contingent claims arrive in phase 5).
// - Quarters are calendar quarters, from the quarter of `start` (or `announced` when there is no start), inclusive.
//   The last quarter is that of `end`; without an end, the start quarter plus the length stated in `terms.maturity`
//   (only when the terms are public at asOf); otherwise `defaultContractQuarters` (leases, chips) or
//   `defaultLoanTermQuarters` (loans) from config/engine-params.json.
// - Multiple payers and payees: every payer owes every payee an equal share, amount / (payers × payees).
// - A deal whose status as of the view is cancelled or replaced owes nothing after the quarter of that status entry
//   (that quarter itself is kept). A loan cut off this way repays its remaining principal in that cutoff quarter; a
//   loan cut off before its draw quarter is never drawn.
// - Loan obligations carry the debt id (`<dealId>:<lender>`, one instrument per lender–borrower pair), the quarterly
//   rate (only for a stated fixed rate), the maturity (the quarter the principal falls due) and the recourse, so the
//   finance layer can call drawLoan / repayLoan without re-reading deals. The draw is labelled "GPU-backed loan" only
//   when the collateral, public at asOf, mentions GPUs; otherwise "Borrows".
// - Quarters outside the grid are dropped; the per-quarter amount is not rescaled.
import type { DealType, QuarterKey } from '../data/schema';
import type { DealView } from './asof';
import { param } from './params';
import { loadParams } from './node-io';
import type { EngineParams, FlowKind, Grid } from './types';
import { addQuarters, quarterRange } from '../data/quarters';

export interface Obligation {
  dealId: string;
  payer: string;
  payee: string;
  quarter: QuarterKey;
  amountUsd: number;
  kind: FlowKind;
  label: string;
  /** Loan obligations only (loan-draw, interest, principal): the DebtInstrument id. */
  debtId?: string;
  /** Loan obligations only; undefined for a floating or unstated rate (priced by the finance layer). */
  ratePerQuarter?: number;
  /** Loan obligations only: the quarter the principal falls due (the cutoff quarter for a cancelled loan). */
  maturity?: QuarterKey;
  /** Loan obligations only. */
  recourse?: 'recourse' | 'non-recourse' | 'unknown';
}

/** One lender's share of a loan deal, independent of the grid (draws before it and maturities after it included). */
export interface LoanPosition {
  dealId: string;
  debtId: string;
  lender: string;
  borrower: string;
  principal: number;
  drawQuarter: QuarterKey;
  /** Quarter the principal is repaid: the end of the term, or the cutoff quarter of a cancelled/replaced loan. */
  repayQuarter: QuarterKey;
  ratePerQuarter?: number;
  recourse: 'recourse' | 'non-recourse' | 'unknown';
  /** Label of the draw. */
  label: string;
}

type Rule =
  | { schedule: 'straight-line'; kind: FlowKind; label: string; termParam: string }
  | { schedule: 'once'; kind: FlowKind; label: string }
  | { schedule: 'loan'; termParam: string };

const RULES: Partial<Record<DealType, Rule>> = {
  'compute-lease': { schedule: 'straight-line', kind: 'compute-rent', label: 'Rents compute', termParam: 'defaultContractQuarters' },
  'chip-purchase': { schedule: 'straight-line', kind: 'chip-purchase', label: 'Buys GPUs', termParam: 'defaultContractQuarters' },
  equity: { schedule: 'once', kind: 'equity', label: 'Equity' },
  loan: { schedule: 'loan', termParam: 'defaultLoanTermQuarters' },
  'spv-financing': { schedule: 'loan', termParam: 'defaultLoanTermQuarters' },
};

const LOAN_LABELS = { draw: 'Borrows', gpuDraw: 'GPU-backed loan', interest: 'Interest', principal: 'Repays loan' } as const;

const QUARTERS_PER_YEAR = 4;
const MONTHS_PER_QUARTER = 3;

/** Calendar quarter of an ISO date. */
function dateQuarter(iso: string): QuarterKey {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
  if (!m) throw new Error(`Invalid date (expected YYYY-MM-DD): ${iso}`);
  return `${m[1]}Q${Math.floor((+m[2] - 1) / MONTHS_PER_QUARTER) + 1}`;
}

/**
 * Length in quarters stated in a maturity text, from its first "N years", "N-year" or "N months" phrase
 * ("~6 years plus 1-year option" → 24). Undefined for dates ("Mar 2027", "2045") or no length.
 */
export function parseTermQuarters(maturity: string | undefined): number | undefined {
  if (!maturity) return undefined;
  const m = /(\d+(?:\.\d+)?)[\s-]*(years?|months?)\b/i.exec(maturity);
  if (!m) return undefined;
  const n = Number(m[1]);
  const quarters = m[2].toLowerCase().startsWith('year') ? n * QUARTERS_PER_YEAR : n / MONTHS_PER_QUARTER;
  return Math.max(1, Math.round(quarters));
}

/**
 * Annual rate (0.075 for "7.5%") when the rate text starts with a plain fixed percentage. Floating ("SOFR + 4%") or
 * described rates return undefined: the finance layer prices those from market conditions.
 */
export function parseFixedAnnualRate(rate: string | undefined): number | undefined {
  if (!rate) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*%/.exec(rate);
  return m ? Number(m[1]) / 100 : undefined;
}

/** Quarter after which the deal owes nothing (cancelled or replaced as of the view), else undefined. */
function cutoffQuarter(d: DealView): QuarterKey | undefined {
  if (d.statusAsOf !== 'cancelled' && d.statusAsOf !== 'replaced') return undefined;
  let date: string | undefined;
  for (const s of d.statusHistory) if (s.status === d.statusAsOf && (date === undefined || s.date > date)) date = s.date;
  return date === undefined ? undefined : dateQuarter(date);
}

/** First and last quarter of the deal's term (inclusive). */
function term(d: DealView, defaultQuarters: number): { first: QuarterKey; last: QuarterKey } {
  const first = dateQuarter(d.start ?? d.announced);
  let last: QuarterKey;
  if (d.end !== undefined) {
    last = dateQuarter(d.end);
    if (last < first) throw new Error(`deal ${d.id}: end ${d.end} is before its start quarter ${first}`);
  } else {
    const stated = d.termsHidden ? undefined : parseTermQuarters(d.terms.maturity);
    last = addQuarters(first, (stated ?? defaultQuarters) - 1);
  }
  return { first, last };
}

/**
 * Lender–borrower positions of one loan deal. Payers are the lenders, payees the borrowers; each pair holds an equal
 * share of the hard minimum. Interest is known only for a stated fixed rate.
 */
function positionsOf(d: DealView, termParam: string, params: EngineParams, cutoff: QuarterKey | undefined): LoanPosition[] {
  const total = d.values.hardMinimumUsd;
  if (total === undefined || d.payers.length === 0 || d.payees.length === 0) return [];
  const { first, last } = term(d, param(params, termParam));
  if (cutoff !== undefined && cutoff < first) return [];
  const repayQuarter = cutoff !== undefined && cutoff < last ? cutoff : last;
  const annual = d.termsHidden ? undefined : parseFixedAnnualRate(d.terms.rate);
  const gpuBacked = !d.termsHidden && /gpu/i.test(d.terms.collateral ?? '');
  const share = total / (d.payers.length * d.payees.length);
  return d.payers.flatMap(lender => d.payees.map(borrower => {
    const p: LoanPosition = { dealId: d.id, debtId: `${d.id}:${lender}`, lender, borrower, principal: share, drawQuarter: first,
      repayQuarter, recourse: d.terms.recourse, label: gpuBacked ? LOAN_LABELS.gpuDraw : LOAN_LABELS.draw };
    if (annual !== undefined) p.ratePerQuarter = annual / QUARTERS_PER_YEAR;
    return p;
  }));
}

/** Every loan position (loan and spv-financing deals with a hard minimum), on no grid; see the rules above. */
export function loanPositions(deals: readonly DealView[], params: EngineParams): LoanPosition[] {
  const out: LoanPosition[] = [];
  for (const d of deals) {
    const rule = d.types.length > 0 ? RULES[d.types[0]] : undefined;
    if (rule?.schedule === 'loan') out.push(...positionsOf(d, rule.termParam, params, cutoffQuarter(d)));
  }
  return out;
}

/** Obligations from each deal's hard minimum over the grid; see the rules at the top of this file. */
/** `factors` (games mode): realisation discount per deal id for announced deals (players/deals.ts); default 1. */
export function scheduleObligations(deals: readonly DealView[], grid: Grid, params: EngineParams, factors: Readonly<Record<string, number>> = {}): Obligation[] {
  const inGrid = new Set(grid.quarters);
  const out: Obligation[] = [];
  for (const d of deals) {
    const raw = d.values.hardMinimumUsd;
    const total = raw === undefined ? undefined : Object.hasOwn(factors, d.id) ? raw * factors[d.id] : raw;
    const rule = d.types.length > 0 ? RULES[d.types[0]] : undefined;
    if (total === undefined || !rule || d.payers.length === 0 || d.payees.length === 0) continue;
    const cutoff = cutoffQuarter(d);
    const share = total / (d.payers.length * d.payees.length);
    const emit = (payer: string, payee: string, quarter: QuarterKey, amountUsd: number, kind: FlowKind, label: string) => {
      if (!inGrid.has(quarter) || (cutoff !== undefined && quarter > cutoff)) return;
      out.push({ dealId: d.id, payer, payee, quarter, amountUsd, kind, label });
    };
    const pairs = d.payers.flatMap(payer => d.payees.map(payee => ({ payer, payee })));

    if (rule.schedule === 'once') {
      const q = dateQuarter(d.start ?? d.announced);
      for (const { payer, payee } of pairs) emit(payer, payee, q, share, rule.kind, rule.label);
    } else if (rule.schedule === 'straight-line') {
      const { first, last } = term(d, param(params, rule.termParam));
      const quarters = quarterRange(first, last);
      const n = quarters.length, ramp = !d.termsHidden && d.terms.ramp === 'linear';
      quarters.forEach((q, i) => { for (const { payer, payee } of pairs) emit(payer, payee, q, share * (ramp ? (2 * (i + 1)) / (n * (n + 1)) : 1 / n), rule.kind, rule.label); });
    } else {
      for (const p of positionsOf(d, rule.termParam, params, cutoff)) {
        const emitLoan = (payer: string, payee: string, q: QuarterKey, amountUsd: number, kind: FlowKind, label: string) => {
          if (!inGrid.has(q)) return;
          const o: Obligation = { dealId: d.id, payer, payee, quarter: q, amountUsd, kind, label, debtId: p.debtId,
            maturity: p.repayQuarter, recourse: p.recourse };
          if (p.ratePerQuarter !== undefined) o.ratePerQuarter = p.ratePerQuarter;
          out.push(o);
        };
        emitLoan(p.lender, p.borrower, p.drawQuarter, p.principal, 'loan-draw', p.label);
        if (p.ratePerQuarter !== undefined) {
          for (const q of quarterRange(addQuarters(p.drawQuarter, 1), p.repayQuarter)) {
            emitLoan(p.borrower, p.lender, q, p.principal * p.ratePerQuarter, 'interest', LOAN_LABELS.interest);
          }
        }
        emitLoan(p.borrower, p.lender, p.repayQuarter, p.principal, 'principal', LOAN_LABELS.principal);
      }
    }
  }
  return out;
}

/** Identity of one commitment between two parties under one deal (all its quarters share the key). */
export const obligationKey = (o: Pick<Obligation, 'dealId' | 'payer' | 'payee' | 'kind'>): string => `${o.dealId}|${o.payer}|${o.payee}|${o.kind}`;

/**
 * Applies a lab's commitment outcome from quarter `quarter` on (phase 4, players/labs.ts):
 * - delay: this quarter's payment moves one quarter later, raised by `penaltyRate` (dropped if past the grid end);
 * - renegotiate: this and every later payment is scaled to `share`;
 * - walk: this and every later payment is removed (written down; nothing is paid);
 * - pay: unchanged.
 * Rescheduling moves no money, so it never changes net financial assets. Other commitments are untouched.
 */
export function rescheduleCommitment(obligations: Obligation[], key: string, quarter: QuarterKey,
  outcome: 'pay' | 'delay' | 'renegotiate' | 'walk', share: number, penaltyRate: number, grid: Grid): Obligation[] {
  if (outcome === 'pay') return obligations;
  const mine = (o: Obligation) => obligationKey(o) === key && o.quarter >= quarter;
  if (outcome === 'walk') return obligations.filter(o => !mine(o));
  if (outcome === 'renegotiate') return obligations.map(o => (mine(o) ? { ...o, amountUsd: o.amountUsd * Math.max(0, Math.min(1, share)) } : o));
  const next = addQuarters(quarter, 1);
  const onGrid = grid.quarters.includes(next);
  const out: Obligation[] = [];
  for (const o of obligations) {
    if (obligationKey(o) === key && o.quarter === quarter) {
      if (onGrid) out.push({ ...o, quarter: next, amountUsd: o.amountUsd * (1 + penaltyRate) });
    } else out.push(o);
  }
  return out;
}

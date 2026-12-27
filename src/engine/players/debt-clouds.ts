// Debt-funded clouds (spec §8.4): each quarter Oracle, CoreWeave, Nebius and Lambda choose to expand, hold or shrink
// capacity by prospect theory against their own recent growth (below the reference point, riskier options gain weight),
// raise new credit against GPU collateral and cash flow (financial accelerator), and choose in advance how they would
// cover a cash shortfall: refinance, sell GPUs, issue stock or default — a two-level game with the lender's response.
import { usedPriceFactor } from '../bust';
import { equityDrop, type EquityEstimate } from '../estimates';
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import { argmaxIndex, prospectValue, solveTree, type GameNode } from '../games';
import type { EngineState } from '../init';
import { ladderOn, lendable, newLoanPct, openingLoanPct, otherBusinessCash } from '../credit-rating';
import { ACTION_GROWTH, DEBT_FUNDED } from '../layers/clouds';
import { chipBookValue } from '../layers/finance';
import { lendersCut } from '../panic';
import { param } from '../params';
import { tenantFactor } from '../tenants';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import type { Option } from './hyperscalers';

export const DEBT_CLOUDS: readonly string[] = DEBT_FUNDED;
const ACTIONS = ['expand', 'hold', 'shrink'] as const;
type Action = typeof ACTIONS[number];
const SHORTFALL = ['refinance', 'sell-gpus', 'issue-stock', 'default'] as const;
const PCT = 100;
const QUARTERS_PER_YEAR = 4;
const LOOKBACK = 4;

export interface DebtCloudContext {
  id: string;
  /** Expected quarterly growth of the firm's AI demand. */
  expectedGrowth: number;
  /** Reference point: the firm's own quarterly growth over the last 4 quarters. */
  reference: number;
  rent: number;
  /** Last quarter's operating cash flow (opening: the last reported quarter). */
  ocf: number;
  cash: number;
  debt: number;
  /** Cash the model will actually collect this quarter before payments due (AI rent after costs, plus other business). */
  cashIn: number;
  /** Payments due this quarter (scheduled obligations plus interest on debt without a schedule). */
  dues: number;
  chipBook: number;
  /** Latest reported public float (what shareholders lose in a default); 0 for private firms. */
  equityValue: number;
  gpuResale: number;
  creditOpen: boolean;
  loanRatePerQuarter: number;
  /** Cut in lending to AI firms after failures, 0–1 (panic.ts). */
  lendersCut?: number;
  /** Share-price drop on an equity raise known at the run's as-of date (absent: the assumption). */
  equityEstimate?: EquityEstimate;
}

export function debtCloudContext(s: EngineState, c: Conditions, p: EngineParams, id: string): DebtCloudContext {
  const m = s.memory, quarter = s.grid.quarters[s.q];
  const rent = m[`rent:${id}`] ?? 0;
  if (s.q > 0 && rent > 0) m[`renthist:${id}:${s.q - 1}`] = rent;
  const past = m[`renthist:${id}:${s.q - 1 - LOOKBACK}`];
  const yoy = m[`revyoy:${id}`];
  const reference = past && rent > 0 ? (rent / past) ** (1 / LOOKBACK) - 1
    : yoy !== undefined && yoy > -1 ? (1 + yoy) ** (1 / LOOKBACK) - 1 : (s.expectations[id] ?? 0);
  const rf = c.riskFree.values[s.q], spread = c.creditSpread.values[s.q];
  const loanRate = newLoanPct(s, id, rf, spread, param(p, 'newLoanRateSpreadOverRiskFree'), p) / PCT / QUARTERS_PER_YEAR;
  const unstatedRate = ladderOn(s) ? openingLoanPct(s, id, rf, spread, p) / PCT / QUARTERS_PER_YEAR : loanRate;
  const sheet = s.ledger.sheets[id];
  const debt = sheet?.debt.reduce((t, d) => t + d.principal, 0) ?? 0;
  const scheduled = s.obligations.filter(o => o.quarter === quarter && o.payer === id && o.kind !== 'loan-draw').reduce((t, o) => t + o.amountUsd, 0);
  const scheduledDebt = new Set(s.obligations.filter(o => o.kind === 'interest' && o.debtId).map(o => o.debtId));
  const unscheduledInterest = (sheet?.debt ?? []).filter(d => !scheduledDebt.has(d.id))
    .reduce((t, d) => t + d.principal * (Number.isFinite(d.ratePerQuarter) ? d.ratePerQuarter! : unstatedRate), 0);
  return {
    id, expectedGrowth: (1 + (s.expectations[id] ?? 0)) * tenantFactor(s, id, p) - 1, reference, rent,
    // Whole-company cash flow: the reported opening figure carries the non-AI business, the modelled one the AI rent.
    ocf: Math.max(m[`ocf0:${id}`] ?? -Infinity, m[`ocf:${id}`] ?? rent * (1 - param(p, 'cloudOperatingCostRatio'))),
    cashIn: rent * (1 - param(p, 'cloudOperatingCostRatio')) + otherBusinessCash(s, id, p),
    cash: Math.max(0, sheet?.cash ?? 0), debt, dues: scheduled + unscheduledInterest,
    chipBook: chipBookValue(s, id, p), gpuResale: c.gpuResale.values[s.q] * usedPriceFactor(s),
    // What owners lose in a default: market value where reported, else book equity, else contracted backlog after costs.
    equityValue: m[`float:${id}`] ?? m[`equity:${id}`]
      ?? s.obligations.filter(o => o.payee === id && o.quarter >= quarter).reduce((t, o) => t + o.amountUsd, 0) * (1 - param(p, 'cloudOperatingCostRatio')),
    creditOpen: spread <= param(p, 'maxLendingCreditSpread') && lendable(s, id, p), loanRatePerQuarter: loanRate, lendersCut: lendersCut(s), equityEstimate: s.restraint?.equity,
  };
}

/**
 * Expand / hold / shrink as lotteries over demand growth (expected ± demandGrowthSpread, equal odds). Revenue growth
 * is capped by capacity growth, and capacity built beyond demand is written down over the horizon. With the rating ladder,
 * capacity added is paid for with loans, so it also costs interest over the horizon. With prospect
 * theory each outcome is valued against the reference point (Tversky & Kahneman 1992); without it, by its expected value.
 */
export function actionOptions(ctx: DebtCloudContext, p: EngineParams, th: Theories): Option[] {
  const spread = param(p, 'demandGrowthSpread');
  const idle = param(p, 'decisionHorizonQuarters') / param(p, 'gpuAccountingLifeQuarters');
  const interest = theoryOn(th, 'ratingLadder') * param(p, 'decisionHorizonQuarters') * ctx.loanRatePerQuarter;
  const pt = theoryOn(th, 'prospectTheory') === 1;
  return ACTIONS.map(a => {
    const x = ACTION_GROWTH[a];
    const outcome = (d: number) => Math.min(d, x) - idle * Math.max(0, x - d) - interest * x;
    const high = outcome(ctx.expectedGrowth + spread), low = outcome(ctx.expectedGrowth - spread);
    const value = pt ? (prospectValue(high - ctx.reference) + prospectValue(low - ctx.reference)) / 2 : (high + low) / 2;
    return { label: a[0].toUpperCase() + a.slice(1), utility: value, parts: { outcomeIfDemandHigh: high, outcomeIfDemandLow: low, value } };
  });
}

/** New credit available this quarter: with the financial accelerator, a haircut on GPU collateral at resale value
 *  plus a multiple of operating cash flow (Bernanke, Gertler & Gilchrist 1999); without it, the phase 2 multiple of rent. */
export function creditCapacity(ctx: DebtCloudContext, p: EngineParams, th: Theories): number {
  const willing = 1 - (ctx.lendersCut ?? 0);
  if (!theoryOn(th, 'financialAccelerator')) return willing * ctx.rent * param(p, 'creditCapacityMultipleOfRent');
  return willing * (param(p, 'collateralHaircut') * Math.max(0, ctx.gpuResale) * ctx.chipBook + param(p, 'ocfMultiple') * Math.max(0, ctx.ocf));
}

export { equityDrop }; // cloud equity-raise design 2026-12-20 (lives in estimates.ts so finance can use it)

/** The firm's move (refinance / sell GPUs / issue stock / default) and, after a refinancing request, the lender's (roll over / refuse).
 *  Payoffs in USD over the decision horizon. A failed attempt (refused, or a sale that cannot cover the gap) ends in
 *  default after a lost quarter, costing one quarter of interest on the shortfall. */
export function shortfallGame(ctx: DebtCloudContext, short: number, p: EngineParams, th: Theories): { tree: GameNode; choice: typeof SHORTFALL[number] } {
  const H = param(p, 'decisionHorizonQuarters');
  // Defaulting loses the business: its market value where reported, else its operating cash over the horizon. (The
  // model carries only a cloud's AI business, so modelled cash flow alone would understate what a default costs.)
  const franchise = Math.max(Math.max(0, ctx.ocf) * H, ctx.equityValue);
  const defaultPayoff = -franchise;
  const failed = defaultPayoff - short * ctx.loanRatePerQuarter;
  const capacity = creditCapacity(ctx, p, th);
  const collateral = param(p, 'collateralHaircut') * Math.max(0, ctx.gpuResale) * ctx.chipBook;
  const recovery = Math.min(1, collateral / Math.max(1, ctx.debt + short));
  const pd = capacity > 0 ? Math.min(1, short / capacity) : 1;
  const lenderRoll = short * (ctx.loanRatePerQuarter * H - pd * (1 - recovery));
  const worth = Math.max(0, ctx.gpuResale) * ctx.chipBook;
  const canSell = worth >= short && worth > 0;
  const soldShare = canSell ? short / worth : 1;
  const sellPayoff = canSell ? -(soldShare * franchise) - (short / ctx.gpuResale - short) : failed;
  const note = ctx.chipBook > 0 ? undefined : 'No GPUs on the books to sell (assumed none owned outright)';
  // Issue stock: existing owners lose the announcement drop on the whole market value plus the fee; with the pecking
  // order off the drop (Myers & Majluf's adverse-selection cost) is not charged.
  const canIssue = Number.isFinite(ctx.equityValue) && ctx.equityValue > short;
  const drop = canIssue && theoryOn(th, 'peckingOrder') ? equityDrop(ctx.equityEstimate, short / ctx.equityValue) : 0;
  const issuePayoff = canIssue ? drop * ctx.equityValue - param(p, 'equityIssueFeeRate') * short : failed;
  // The lender best-responds: it rolls whenever rolling pays it more than refusing (and credit is open).
  const lenderRolls = ctx.creditOpen && lenderRoll > 0;
  const tree: GameNode = {
    id: 'firm', mover: ctx.id, label: 'Cash short', children: [
      { id: 'refinance', mover: 'lender', label: 'Refinance', children: [
        { id: 'roll', label: 'Roll over', payoffs: { [ctx.id]: -short * ctx.loanRatePerQuarter * H, lender: lenderRoll },
          ...(ctx.creditOpen ? {} : { infeasible: true as const, note: 'Lenders will not lend: the credit spread or its debt is too high' }) },
        { id: 'refuse', label: 'Refuse', payoffs: { [ctx.id]: failed, lender: 0 } },
      ] },
      { id: 'sell', label: 'Sell GPUs', payoffs: { [ctx.id]: sellPayoff, lender: 0 }, ...(note ? { note } : {}) },
      { id: 'issue-stock', label: 'Issue stock', payoffs: { [ctx.id]: issuePayoff, lender: 0 },
        ...(canIssue ? {} : { infeasible: true as const, note: "Raise would exceed the firm's market value" }) },
      { id: 'default', label: 'Default', payoffs: { [ctx.id]: defaultPayoff, lender: -(ctx.debt * (1 - recovery)) } },
    ],
  };
  // Scaled by the shortfall itself, so a few million dollars between options stays a close call.
  const [roll, refuse] = tree.children![0].children!;
  const solved = solveTree({ ...tree, children: [{ ...tree.children![0], children: [lenderRolls ? roll : refuse] }, ...tree.children!.slice(1)] },
    param(p, 'lambdaDebtCloud'), Math.max(short, 1));
  // Put the lender's other option back in the record, never chosen.
  const refi = solved.children![0];
  refi.children = [{ ...roll, prob: lenderRolls ? 1 : 0, chosen: lenderRolls && refi.chosen }, { ...refuse, prob: lenderRolls ? 0 : 1, chosen: !lenderRolls && refi.chosen }];
  const i = argmaxIndex(solved.children!.map(k => k.prob ?? 0));
  return { tree: solved, choice: SHORTFALL[i] };
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;
const pctQ = (g: number) => `${(g * PCT).toFixed(1)}%`;

export function decideDebtClouds(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const quarter = s.grid.quarters[s.q];
  const lambda = param(p, 'lambdaDebtCloud');
  const out: DecisionRecord[] = [];
  for (const id of DEBT_CLOUDS) {
    if (s.active[id] === false || s.defaulted[id]) continue;
    const ctx = debtCloudContext(s, c, p, id);
    const rec = makeRecord({ quarter, playerId: id, game: 'payoff-table', lambda, options: actionOptions(ctx, p, th),
      question: 'Expand, hold or shrink capacity?',
      reason: o => `${o.label}: demand expected to grow ${pctQ(ctx.expectedGrowth)} a quarter against its own recent ${pctQ(ctx.reference)}`
        + (theoryOn(th, 'prospectTheory') ? (ctx.expectedGrowth < ctx.reference ? ' (behind its reference point, so more willing to gamble)' : '') : '') });
    s.plan.cloudAction[id] = ACTIONS[rec.chosen] as Action;
    out.push(compactRecord(rec, false));
    if (theoryOn(th, 'financialAccelerator')) s.plan.creditCapacity[id] = lendable(s, id, p) ? creditCapacity(ctx, p, th) : 0;

    // Plan only for a shortfall the firm expects this quarter; an unexpected one follows the phase 2 rule (borrow while
    // credit is open, else default).
    // Shut out by lenders (rating ladder), it counts only cash the model will collect, and pays its bills before building
    // (layers/clouds.ts keeps `reserve:<id>` back).
    const shut = !lendable(s, id, p);
    s.memory[`shut:${id}`] = shut ? 1 : 0;
    s.memory[`reserve:${id}`] = shut ? Math.max(0, ctx.dues - ctx.cashIn) : 0;
    const expectedShort = ctx.dues - ctx.cash - Math.max(0, shut ? ctx.cashIn : ctx.ocf);
    delete s.plan.shortfall[id];
    delete s.plan.issueValue[id];
    if (expectedShort > 0) {
      const g = shortfallGame(ctx, expectedShort, p, th);
      s.plan.shortfall[id] = g.choice;
      if (g.choice === 'issue-stock') s.plan.issueValue[id] = ctx.equityValue;
      out.push({ quarter, playerId: id, game: 'game-tree', question: 'How to cover a cash shortfall?',
        options: g.tree.children!.map(k => ({ label: k.label, utility: k.payoffs?.[id] ?? 0, parts: { lender: k.payoffs?.lender ?? 0 }, prob: k.prob ?? 0 })),
        chosen: SHORTFALL.indexOf(g.choice), tree: g.tree,
        reason: `${g.tree.children![SHORTFALL.indexOf(g.choice)].label} to cover an expected ${fmtB(expectedShort)} shortfall`
          + (g.choice === 'issue-stock' ? ` (shares expected to fall ${(-PCT * (theoryOn(th, 'peckingOrder')
            ? equityDrop(ctx.equityEstimate, expectedShort / ctx.equityValue) : 0)).toFixed(1)}%)` : '')
          + (ctx.creditOpen ? '' : '; lenders will not lend to it now') });
    }
  }
  return out;
}

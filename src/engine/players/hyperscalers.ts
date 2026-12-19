// Hyperscalers (spec §8.4): the capex race and the in-house chip share. Each quarter the four cash-funded clouds
// choose AI capex growth by damped quantal best response to each other's average (a simultaneous-move game over a
// 6-option menu), and Alphabet and Amazon move the share of chip spend on their own designs by at most 2 points.
// All utility parts are in units of the firm's last-quarter AI capex (chip parts: of its chip budget), so one lambda
// works for every firm.
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import { argmaxIndex, dampedBestResponse, quantal } from '../games';
import type { EngineState } from '../init';
import { CASH_FUNDED, overExtrapolationFor } from '../layers/clouds';
import { param } from '../params';
import { noteRestraintStart } from './restraint';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';

export const HYPERSCALERS: readonly string[] = CASH_FUNDED;
export const CAPEX_OPTIONS = [-0.2, -0.1, 0, 0.1, 0.2, 0.3] as const;
const SHARE_STEPS = [-0.02, 0, 0.02] as const;
/** Own-design chip programmes with a public partner (Google TPU with Broadcom, Amazon Trainium with Marvell). */
export const CUSTOM_PARTNER: Readonly<Record<string, string>> = { alphabet: 'broadcom', amazon: 'marvell' };
const PCT = 100;
const QUARTERS_PER_YEAR = 4;

export interface HyperscalerContext {
  id: string;
  /** Last quarter's AI capex (opening: last reported capex × hyperscalerAiCapexShare). */
  lastCapex: number;
  /** The firm's own forecast of the capex its expected demand needs (the phase 2 momentum rule). */
  need: number;
  cash: number;
  /** Non-AI operating cash this quarter. */
  core: number;
  /** Last quarter's AI rent. */
  rent: number;
  debt: number;
  /** Yearly EBITDA proxy: 4 × (core cash + rent after operating costs). */
  ebitda: number;
  /** Debt / EBITDA the firm usually holds (its last 8 reported quarters); NaN when unknown. */
  leverageTarget: number;
  /** Public float / book equity (latest known); NaN when unknown. */
  q: number;
  /** (Operating cash flow − capex) / revenue over the last 4 reported quarters; NaN when unknown. */
  fcfMargin: number;
  debtRatePerQuarter: number;
  equityRatePerQuarter: number;
  chipBudget: number;
  customShare: number;
  hasPartner: boolean;
  nvPriceIndex: number;
  /** Share of last quarter's chip demand that supply could ship. */
  fill: number;
}

export function hyperscalerContext(s: EngineState, c: Conditions, p: EngineParams, id: string): HyperscalerContext {
  noteRestraintStart(s, id, p);
  const m = s.memory;
  const lastCapex = m[`aicapex:${id}`] ?? (m[`capex:${id}`] ?? 0) * param(p, 'hyperscalerAiCapexShare');
  const growth = s.expectations[id] ?? 0;
  const need = lastCapex * (1 + growth) * overExtrapolationFor(s, id, p);
  const rent = m[`rent:${id}`] ?? 0;
  const core = m[`corecash:${id}`] ?? 0;
  const sheet = s.ledger.sheets[id];
  const rf = c.riskFree.values[s.q], spread = c.creditSpread.values[s.q];
  const debtRate = (rf + spread) / PCT / QUARTERS_PER_YEAR;
  const hasPartner = Object.hasOwn(CUSTOM_PARTNER, id);
  return {
    id, lastCapex, need, rent, core,
    cash: Math.max(0, sheet?.cash ?? 0),
    debt: sheet?.debt.reduce((t, d) => t + d.principal, 0) ?? 0,
    ebitda: QUARTERS_PER_YEAR * (core + rent * (1 - param(p, 'cloudOperatingCostRatio'))),
    leverageTarget: m[`levtarget:${id}`] ?? NaN,
    q: m[`q:${id}`] ?? NaN,
    fcfMargin: m[`fcfm:${id}`] ?? NaN,
    debtRatePerQuarter: debtRate,
    equityRatePerQuarter: (rf + param(p, 'equityCostOverRiskFree')) / PCT / QUARTERS_PER_YEAR,
    chipBudget: lastCapex * param(p, 'chipShareOfAiCapex'),
    customShare: s.plan.customShare[id] ?? (hasPartner ? param(p, 'customChipShareOfBudget') : 0),
    hasPartner,
    nvPriceIndex: s.plan.nvidia.priceIndex,
    fill: m['chips:fill'] ?? 1,
  };
}

export interface Option { label: string; utility: number; parts: Record<string, number> }

const growthLabel = (g: number) => (g === 0 ? 'Hold' : `${g > 0 ? '+' : '−'}${Math.round(Math.abs(g) * PCT)}%`);

/** Utility of each capex growth option given the rivals' average growth. */
export function capexOptions(ctx: HyperscalerContext, rivalsAvg: number, p: EngineParams, th: Theories): Option[] {
  const H = param(p, 'decisionHorizonQuarters');
  const scale = ctx.lastCapex > 0 ? ctx.lastCapex : 1;
  const rentPerCapex = (H * (1 - param(p, 'cloudOperatingCostRatio'))) / param(p, 'capexPerQuarterlyRentUsd');
  const depreciation = H / param(p, 'gpuAccountingLifeQuarters');
  const funds = ctx.cash + ctx.core + ctx.rent;
  const flat = theoryOn(th, 'peckingOrder') === 0;
  return CAPEX_OPTIONS.map(g => {
    const capex = ctx.lastCapex * (1 + g);
    // Capacity beyond the firm's own forecast of need earns nothing over the horizon.
    // Capacity up to need earns full rent; beyond it the same demand is spread over more capacity, so rent per unit
    // falls (total rent need²/capex) — overbuilding costs depreciation and financing and lowers prices.
    const earned = rentPerCapex * (capex <= ctx.need || capex <= 0 ? capex : (ctx.need * ctx.need) / capex);
    // Pecking order: cash first (no cost), then debt, then equity; switched off, every dollar costs the debt rate.
    const gap = Math.max(0, capex - funds);
    const debtRoom = Math.max(0, ctx.ebitda * param(p, 'maxDebtToEbitda') - ctx.debt);
    const fromDebt = Math.min(gap, debtRoom), fromEquity = gap - fromDebt;
    const financing = H * (flat ? capex * ctx.debtRatePerQuarter
      : fromDebt * ctx.debtRatePerQuarter + fromEquity * ctx.equityRatePerQuarter);
    const profit = (earned - depreciation * capex - financing) / scale;
    const behind = -param(p, 'behindPenalty') * Math.max(0, rivalsAvg - g);
    const levAfter = ctx.ebitda > 0 ? (ctx.debt + fromDebt) / ctx.ebitda : 0;
    const financingRisk = Number.isFinite(ctx.leverageTarget)
      ? -theoryOn(th, 'tradeOff') * param(p, 'leverageCost') * Math.max(0, levAfter - ctx.leverageTarget) : 0;
    const tobinsQ = Number.isFinite(ctx.q) ? theoryOn(th, 'tobinsQ') * param(p, 'qWeight') * (ctx.q - 1) * g : 0;
    const empire = Number.isFinite(ctx.fcfMargin) ? theoryOn(th, 'empireBuilding') * param(p, 'empireWeight') * ctx.fcfMargin * g : 0;
    const parts = { profit, behind, financingRisk, tobinsQ, empire };
    return { label: growthLabel(g), utility: profit + behind + financingRisk + tobinsQ + empire, parts };
  });
}

/** Utility of moving the own-chip share down 2 points, holding, or up 2 points (transaction-cost theory). */
export function customShareOptions(ctx: HyperscalerContext, p: EngineParams, th: Theories): Option[] {
  const tc = theoryOn(th, 'transactionCosts');
  return SHARE_STEPS.map(d => {
    // Own chips take the easiest workloads first, so their cost per unit of work rises with the share they carry:
    // cost ratio × (1 + share). The saving vanishes at share = price index / cost ratio − 1 (an interior settling point).
    const after = Math.min(1, Math.max(0, ctx.customShare + d));
    const costSaving = tc * (ctx.nvPriceIndex - param(p, 'customChipCostRatio') * (1 + after)) * d;
    const supplyRisk = (1 - ctx.fill) * d;
    const switching = -param(p, 'switchingCost') * Math.abs(d);
    return { label: d === 0 ? 'Hold' : `${d > 0 ? '+' : '−'}2 points`, utility: costSaving + supplyRisk + switching, parts: { costSaving, supplyRisk, switching } };
  });
}

const expected = (opts: Option[], lambda: number) => quantal(opts.map(o => o.utility), lambda).reduce((t, pr, i) => t + pr * CAPEX_OPTIONS[i], 0);
const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export function decideHyperscalers(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const quarter = s.grid.quarters[s.q];
  const lambda = param(p, 'lambdaHyperscaler');
  const firms = HYPERSCALERS.filter(id => s.active[id] !== false && !s.defaulted[id]);
  if (firms.length === 0) return [];
  const ctx = Object.fromEntries(firms.map(id => [id, hyperscalerContext(s, c, p, id)]));
  const rivalsAvg = (id: string, prof: Record<string, number>) => {
    const others = firms.filter(x => x !== id);
    return others.length ? others.reduce((t, x) => t + prof[x], 0) / others.length : 0;
  };
  const br = dampedBestResponse(firms, (id, prof) => expected(capexOptions(ctx[id], rivalsAvg(id, prof), p, th), lambda),
    Object.fromEntries(firms.map(id => [id, 0])),
    { damping: param(p, 'bestResponseDamping'), maxIter: param(p, 'bestResponseMaxIter'), distance: (a, b) => Math.abs(a - b), tol: param(p, 'bestResponseTolerance') });

  const out: DecisionRecord[] = [];
  for (const id of firms) {
    const avg = rivalsAvg(id, br.profile);
    const opts = capexOptions(ctx[id], avg, p, th);
    const col = argmaxIndex(CAPEX_OPTIONS.map(g => -Math.abs(g - avg)));
    const byRival = CAPEX_OPTIONS.map(r => capexOptions(ctx[id], r, p, th)); // one solve per rival column
    const table = { rowLabel: 'Own capex growth', colLabels: CAPEX_OPTIONS.map(g => `Rivals ${growthLabel(g)}`),
      rows: CAPEX_OPTIONS.map((g, i) => ({ label: growthLabel(g), cells: byRival.map(col => col[i].utility) })),
      chosen: [0, col] as [number, number] };
    const rec = makeRecord({ quarter, playerId: id, game: 'payoff-table', lambda, options: opts, table,
      question: 'How fast to grow AI capex this quarter?',
      reason: (o, all) => {
        const next = [...all].sort((a, b) => b.prob - a.prob)[1];
        return `${o.label} AI capex (aiming for ${fmtB(ctx[id].lastCapex * (1 + CAPEX_OPTIONS[all.indexOf(o)]))}; cash available can cap it): beats ${next?.label ?? 'the alternatives'} with rivals averaging ${growthLabel(Math.round(avg * 20) / 20)}${br.converged ? '' : ' (best responses did not settle)'}`;
      } });
    rec.table!.chosen = [rec.chosen, col];
    s.plan.capexGrowth[id] = CAPEX_OPTIONS[rec.chosen];
    out.push(compactRecord(rec, false));

    const c0 = ctx[id].customShare;
    if (!ctx[id].hasPartner) { s.plan.customShare[id] = 0; continue; }
    const shareRec = makeRecord({ quarter, playerId: id, game: 'payoff-table', lambda,
      options: customShareOptions(ctx[id], p, th), question: 'Share of chips from own designs',
      reason: (o, all) => `${o.label} to ${(Math.min(1, Math.max(0, c0 + SHARE_STEPS[all.indexOf(o)])) * PCT).toFixed(1)}% own chips (saving vs NVIDIA price, supply shortfall, switching cost)` });
    s.plan.customShare[id] = Math.min(1, Math.max(0, c0 + SHARE_STEPS[shareRec.chosen]));
    out.push(compactRecord(shareRec, false));
  }
  return out;
}

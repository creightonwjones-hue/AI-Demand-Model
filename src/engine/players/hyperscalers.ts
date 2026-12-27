// Hyperscalers (spec §8.4): the capex race and the in-house chip share. Each quarter the four cash-funded clouds
// choose AI capex growth by damped quantal best response to each other's average (a simultaneous-move game over a
// 6-option menu), and Alphabet and Amazon move the share of chip spend on their own designs by at most 2 points.
// All utility parts are in units of the firm's last-quarter AI capex (chip parts: of its chip budget), so one lambda
// works for every firm.
import { newLoanPct } from '../credit-rating';
import { firmCostShare } from '../politics/effects';
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import { argmaxIndex, dampedBestResponse, quantal } from '../games';
import { stakeLoss } from '../bust';
import { justifiedCapex } from '../demand-pull';
import type { EngineState } from '../init';
import { CASH_FUNDED, overExtrapolationFor } from '../layers/clouds';
import { param } from '../params';
import { tenantFactor } from '../tenants';
import { contestedness, noteRestraintStart, scaleCapexOcf, signalFloor, signalLine, signalValues, SIGNALS, type Signal } from './restraint';
import type { Conditions, DecisionRecord, EngineEvent, EngineParams, Theories } from '../types';

export const HYPERSCALERS: readonly string[] = CASH_FUNDED;
export const CAPEX_OPTIONS = [-0.2, -0.1, 0, 0.1, 0.2, 0.3] as const;
const SHARE_STEPS = [-0.02, 0, 0.02] as const;
/** Own-design chip programmes with a public partner (Google TPU with Broadcom, Amazon Trainium with Marvell). */
export const CUSTOM_PARTNER: Readonly<Record<string, string>> = { alphabet: 'broadcom', amazon: 'marvell' };
const PCT = 100;
const QUARTERS_PER_YEAR = 4;

export interface HyperscalerContext {
  id: string;
  /** Extra cost share of the firm's new data-centre building from state and federal policy where it now builds
   *  (politics design 2026-12-19 §7); absent or 0 when politics is not modelled. */
  politicsCost?: number;
  /** Last quarter's AI capex (opening: last reported capex × hyperscalerAiCapexShare). */
  lastCapex: number;
  /** AI capex its expected demand justifies (demand-pull.ts); without the demand anchor, the phase 2 momentum rule. */
  need: number;
  cash: number;
  /** Non-AI operating cash this quarter. */
  core: number;
  /** Last quarter's AI rent. */
  rent: number;
  debt: number;
  /** Written-off stakes in failed labs: they count against what the firm can borrow. */
  stakeLoss?: number;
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
  /** How much of the market is still up for grabs for this firm (0–1) and its three parts (players/restraint.ts). */
  contest: number;
  contestParts: { swing: number; uncontracted: number; gap: number };
  /** The real-options waiting premium from Python's demand estimate; null when the estimate has no σ (not measured). */
  premium: WaitingPremium | null;
  /** Set when Python's demand estimate for this firm is absent (the key it would have): the waiting theory cannot run. */
  demandMissing?: string;
  /** The warning signs at holding capex (raw, scaled 0–1, and which could not be measured). */
  signals: ReturnType<typeof signalValues>;
  /** Cash the capex-against-cash-flow sign measures against, and the firm's usual ratio (NaN when unmeasured). */
  ocfRoom: number;
  ocfUsual: number;
  /** Test-only floor on every warning sign (run.ts Scenario); 0 in every shipped run. */
  signalFloor: number;
}

export interface WaitingPremium { beta: number; premium: number; floorBinds: boolean; capBinds: boolean }

/**
 * Dixit–Pindyck waiting premium (restraint design §5.2): β is the positive root of ½σ²β(β−1) + (r−δ)β − r = 0, with
 * δ = max(realOptionsDeltaFloor, r − drift); premium = min(realOptionsPremiumCap, β/(β−1)). σ, drift and r are annual.
 * With σ = 0 the root is r/(r−δ); when that has no positive solution (demand expected to shrink) waiting is worth
 * nothing and the premium is 1.
 */
export function waitingPremium(sigma: number, drift: number, r: number, p: EngineParams): WaitingPremium {
  const floor = param(p, 'realOptionsDeltaFloor'), cap = param(p, 'realOptionsPremiumCap');
  const floorBinds = r - drift < floor;
  const delta = Math.max(floor, r - drift);
  const a = 0.5 * sigma * sigma, b = r - delta - a;
  let beta: number;
  if (!(r > 0)) beta = Infinity;
  else if (a < 1e-12) beta = b > 0 ? r / b : Infinity;
  else beta = (-b + Math.sqrt(b * b + 4 * a * r)) / (2 * a);
  const raw = Number.isFinite(beta) && beta > 1 ? beta / (beta - 1) : 1;
  return { beta, premium: Math.min(cap, raw), floorBinds, capBinds: raw > cap };
}

const capital = (x: string) => x[0].toUpperCase() + x.slice(1);

export function hyperscalerContext(s: EngineState, c: Conditions, p: EngineParams, id: string): HyperscalerContext {
  noteRestraintStart(s, id, p);
  const m = s.memory;
  const lastCapex = m[`aicapex:${id}`] ?? (m[`capex:${id}`] ?? 0) * param(p, 'hyperscalerAiCapexShare');
  const growth = s.expectations[id] ?? 0;
  const need = (justifiedCapex(s, id, lastCapex) ?? lastCapex) * (1 + growth) * overExtrapolationFor(s, id, p) * tenantFactor(s, id, p);
  const rent = m[`rent:${id}`] ?? 0;
  const core = m[`corecash:${id}`] ?? 0;
  const sheet = s.ledger.sheets[id];
  const rf = c.riskFree.values[s.q], spread = c.creditSpread.values[s.q];
  const debtRate = newLoanPct(s, id, rf, spread, 0, p) / PCT / QUARTERS_PER_YEAR;
  const hasPartner = Object.hasOwn(CUSTOM_PARTNER, id);
  const equityRatePerQuarter = (rf + param(p, 'equityCostOverRiskFree')) / PCT / QUARTERS_PER_YEAR;
  const firms = HYPERSCALERS.filter(f => s.active[f] !== false && !s.defaulted[f]);
  const contest = contestedness(s, id, firms.includes(id) ? firms : [...firms, id], p);
  const d = s.restraint?.demand?.[id];
  const premium = d && d.sigma !== null && d.drift !== null
    ? waitingPremium(d.sigma, d.drift, equityRatePerQuarter * QUARTERS_PER_YEAR, p) : null;
  const signals = signalValues(s, c, p, id, lastCapex);
  const ocfRoom = core + (rent - (m[`rent0:${id}`] ?? rent)) * (1 - param(p, 'cloudOperatingCostRatio'));
  return {
    id, lastCapex, need, rent, core,
    cash: Math.max(0, sheet?.cash ?? 0),
    debt: sheet?.debt.reduce((t, d) => t + d.principal, 0) ?? 0,
    stakeLoss: stakeLoss(s, id),
    ebitda: QUARTERS_PER_YEAR * (core + rent * (1 - param(p, 'cloudOperatingCostRatio'))),
    leverageTarget: m[`levtarget:${id}`] ?? NaN,
    q: m[`q:${id}`] ?? NaN,
    fcfMargin: m[`fcfm:${id}`] ?? NaN,
    debtRatePerQuarter: debtRate,
    equityRatePerQuarter,
    chipBudget: lastCapex * param(p, 'chipShareOfAiCapex'),
    customShare: s.plan.customShare[id] ?? (hasPartner ? param(p, 'customChipShareOfBudget') : 0),
    hasPartner,
    nvPriceIndex: s.plan.nvidia.priceIndex,
    fill: m['chips:fill'] ?? 1,
    contest: contest.value, contestParts: { swing: contest.swing, uncontracted: contest.uncontracted, gap: contest.gap },
    premium, ...(d ? {} : { demandMissing: `demand|${s.restraint?.asOf ?? '?'}|${id}` }),
    signals, ocfRoom, signalFloor: signalFloor(s), politicsCost: firmCostShare(s, id, p),
    ocfUsual: signals.unmeasured.includes('capexOcf') ? NaN : m[`capexocf:usual:${id}`] ?? NaN,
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
  const ro = theoryOn(th, 'realOptions'), co = theoryOn(th, 'caughtOut');
  if (ro && ctx.demandMissing) throw new Error(`estimate missing: ${ctx.demandMissing} — run npm run data:build`);
  // Capacity up to need earns full rent; beyond it the same demand is spread over more capacity, so rent per unit
  // falls (total rent need²/capex) — overbuilding costs depreciation and financing and lowers prices.
  const earnedAt = (capex: number) => rentPerCapex * (capex <= ctx.need || capex <= 0 ? capex : (ctx.need * ctx.need) / capex);
  const earnedHold = earnedAt(ctx.lastCapex);
  // Waiting premium shrunk toward 1 by contestedness (Grenadier 2002): a fully contested market leaves nothing to wait for.
  const eff = ctx.premium ? 1 + (ctx.premium.premium - 1) * (1 - ctx.contest) : 1;
  const caughtScale = co * param(p, 'caughtOutWeight') * param(p, `cautionScale${capital(ctx.id)}`);
  const weight = Object.fromEntries(SIGNALS.map(k => [k, param(p, `caughtOutSignalWeight${capital(k)}`)])) as Record<Signal, number>;
  const scaledAt = (k: Signal, capex: number) => (k !== 'capexOcf' ? ctx.signals.scaled[k]
    : Math.max(ctx.signalFloor, Number.isFinite(ctx.ocfUsual) && ctx.ocfRoom > 0 ? scaleCapexOcf(capex / ctx.ocfRoom, ctx.ocfUsual) : 0));
  const nz = (x: number) => (x === 0 ? 0 : x); // no negative zeros in the record
  return CAPEX_OPTIONS.map(g => {
    const capex = ctx.lastCapex * (1 + g);
    const earned = earnedAt(capex);
    // Pecking order: cash first (no cost), then debt, then equity; switched off, every dollar costs the debt rate.
    const gap = Math.max(0, capex - funds);
    const debtRoom = Math.max(0, ctx.ebitda * param(p, 'maxDebtToEbitda') - ctx.debt - (ctx.stakeLoss ?? 0));
    const fromDebt = Math.min(gap, debtRoom), fromEquity = gap - fromDebt;
    const financing = H * (flat ? capex * ctx.debtRatePerQuarter
      : fromDebt * ctx.debtRatePerQuarter + fromEquity * ctx.equityRatePerQuarter);
    // Politics: conditions, grid-cost rules or tax breaks change the cost of the building (non-chip) part of capex.
    const policy = (ctx.politicsCost ?? 0) * capex * (1 - param(p, 'chipShareOfAiCapex'));
    const profit = (earned - depreciation * capex - financing - policy) / scale;
    // Value of waiting: the rent of capacity added beyond holding, times (1 − 1/premium).
    const waiting = nz(-ro * Math.max(0, earned - earnedHold) / scale * (1 - 1 / eff));
    const behind = nz(-param(p, 'behindPenalty') * ctx.contest * Math.max(0, rivalsAvg - g));
    // Caught out: weighted warning signs times the capacity added beyond the deepest cut. Holding capex still adds
    // capacity each quarter (capex is a flow), so it carries risk; every cut lowers it and the deepest cut bears none
    // (restraint design §5.4 and the §6 bust check — ledger Task 7 ruling).
    const caught = Object.fromEntries(SIGNALS.map(k => [`caught:${k}`, nz(-caughtScale * weight[k] * scaledAt(k, capex) * (g - CAPEX_OPTIONS[0]))]));
    const caughtOut = nz(Object.values(caught).reduce((t, v) => t + v, 0));
    const levAfter = ctx.ebitda > 0 ? (ctx.debt + fromDebt) / ctx.ebitda : 0;
    const financingRisk = Number.isFinite(ctx.leverageTarget)
      ? -theoryOn(th, 'tradeOff') * param(p, 'leverageCost') * Math.max(0, levAfter - ctx.leverageTarget) : 0;
    const tobinsQ = Number.isFinite(ctx.q) ? theoryOn(th, 'tobinsQ') * param(p, 'qWeight') * (ctx.q - 1) * g : 0;
    const empire = Number.isFinite(ctx.fcfMargin) ? theoryOn(th, 'empireBuilding') * param(p, 'empireWeight') * ctx.fcfMargin * g : 0;
    const parts = { profit, waiting, behind, caughtOut, financingRisk, tobinsQ, empire, ...caught };
    return { label: growthLabel(g), utility: profit + waiting + behind + caughtOut + financingRisk + tobinsQ + empire, parts };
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

/** Reason text for the restraint terms, when either is non-zero: the waiting premium and the top three warning signs. */
function restraintNote(ctx: HyperscalerContext, opts: Option[], p: EngineParams): string {
  if (!opts.some(o => o.parts.waiting !== 0 || o.parts.caughtOut !== 0)) return '';
  const bits: string[] = [];
  if (ctx.premium && opts.some(o => o.parts.waiting !== 0)) {
    const eff = 1 + (ctx.premium.premium - 1) * (1 - ctx.contest);
    const binds = [ctx.premium.floorBinds ? "builder's floor on δ binds" : '', ctx.premium.capBinds ? "builder's cap on the premium binds" : ''].filter(Boolean);
    bits.push(`waiting is worth ×${eff.toFixed(2)} (${Math.round(ctx.contest * PCT)}% contested)${binds.length ? ` (${binds.join('; ')})` : ''}`);
  }
  if (opts.some(o => o.parts.caughtOut !== 0)) {
    const top = SIGNALS.map(k => ({ k, w: param(p, `caughtOutSignalWeight${capital(k)}`) * ctx.signals.scaled[k] }))
      .filter(x => x.w > 0).sort((a, b) => b.w - a.w).slice(0, 3);
    if (top.length) bits.push(`top warnings: ${top.map(x => signalLine(x.k, ctx.signals.raw[x.k])).join('; ')}`);
  }
  return bits.length ? `; ${bits.join('; ')}` : '';
}

const SETTLED_CONTEST = 0.3;

/**
 * Turn and re-acceleration events (restraint design §5.5), per firm. race = how much the top option gains on holding in
 * the missing-out term; caution = how much more waiting and caught-out cost the top option than holding.
 * `capex-turn`: caution wins — caution > race and the chosen growth is below what the firm would choose without the
 * waiting and caught-out terms. `capex-reaccelerate`: after a turn, chosen growth rises on the quarter before and is
 * above holding again. Memory: `turned:<id>` (0/1), `capexg:<id>` the last chosen growth.
 */
export function capexTurn(s: EngineState, ctx: HyperscalerContext, opts: Option[], chosen: number): EngineEvent | undefined {
  const m = s.memory, id = ctx.id, quarter = s.grid.quarters[s.q];
  const top = opts[opts.length - 1].parts, hold = opts[CAPEX_OPTIONS.indexOf(0)].parts;
  const race = (top.behind ?? 0) - (hold.behind ?? 0);
  const caution = ((hold.waiting ?? 0) + (hold.caughtOut ?? 0)) - ((top.waiting ?? 0) + (top.caughtOut ?? 0));
  const withoutCaution = argmaxIndex(opts.map(o => o.utility - (o.parts.waiting ?? 0) - (o.parts.caughtOut ?? 0)));
  const g = CAPEX_OPTIONS[chosen], prev = m[`capexg:${id}`];
  m[`capexg:${id}`] = g;
  const name = capital(id);
  if (m[`turned:${id}`] !== 1 && caution > race && chosen < withoutCaution) {
    m[`turned:${id}`] = 1;
    const warn = SIGNALS.map(k => ({ k, w: ctx.signals.scaled[k] })).filter(x => x.w > 0).sort((a, b) => b.w - a.w).slice(0, 3)
      .map(x => signalLine(x.k, ctx.signals.raw[x.k]));
    if (ctx.contest < SETTLED_CONTEST) warn.push('rivals no longer pulling ahead');
    if (ctx.premium && top.waiting) warn.push(`waiting worth ×${(1 + (ctx.premium.premium - 1) * (1 - ctx.contest)).toFixed(2)}`);
    return { quarter, entityId: id, kind: 'capex-turn',
      reason: `${quarter} ${name}: turns cautious, ${growthLabel(g)} instead of ${growthLabel(CAPEX_OPTIONS[withoutCaution])} — ${warn.join('; ') || 'caution outweighs the race'}` };
  }
  if (m[`turned:${id}`] === 1 && prev !== undefined && g > prev && g > 0) {
    m[`turned:${id}`] = 0;
    return { quarter, entityId: id, kind: 'capex-reaccelerate',
      reason: `${quarter} ${name}: speeds capex back up to ${growthLabel(g)} (${Math.round(ctx.contest * PCT)}% contested)` };
  }
  return undefined;
}

/** Reported, not failed (restraint design §6): every hyperscaler turning cautious in the same quarter. */
export function baselineWarnings(events: readonly EngineEvent[]): string[] {
  const byQuarter = new Map<string, Set<string>>();
  for (const e of events) if (e.kind === 'capex-turn') byQuarter.set(e.quarter, (byQuarter.get(e.quarter) ?? new Set()).add(e.entityId));
  return [...byQuarter].filter(([, ids]) => HYPERSCALERS.every(id => ids.has(id))).sort(([a], [b]) => a.localeCompare(b))
    .map(([q]) => `all four firms turned in the same quarter (${q})`);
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
        return `${o.label} AI capex (aiming for ${fmtB(ctx[id].lastCapex * (1 + CAPEX_OPTIONS[all.indexOf(o)]))}; cash available can cap it): beats ${next?.label ?? 'the alternatives'} with rivals averaging ${growthLabel(Math.round(avg * 20) / 20)}${br.converged ? '' : ' (best responses did not settle)'}${restraintNote(ctx[id], opts, p)}`;
      } });
    rec.table!.chosen = [rec.chosen, col];
    s.plan.capexGrowth[id] = CAPEX_OPTIONS[rec.chosen];
    const turn = capexTurn(s, ctx[id], opts, rec.chosen);
    if (turn) (s.decisionEvents ??= []).push(turn);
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

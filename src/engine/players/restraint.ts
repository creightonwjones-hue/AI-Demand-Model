// Hyperscaler restraint (design 2026-12-19 §5.3, §5.4): the warning signs of getting caught out and how contested the
// market still is, per firm and quarter. Each sign is scaled to 0–1 (the full-scale values are labelled assumptions in
// config/engine-params.json); a sign whose inputs are missing is 0 and listed as unmeasured, never NaN.
import type { AsOfData } from '../asof';
import type { Estimates } from '../estimates';
import { addQuarters } from '../../data/quarters';
import type { Metric, QuarterKey } from '../../data/schema';
import type { EngineState } from '../init';
import { param } from '../params';
import { energisedMw } from '../power/sites';
import type { Conditions, EngineParams } from '../types';

export type Signal = 'capexOcf' | 'deprLoad' | 'powerBacklog' | 'transformer' | 'opposition' | 'idle' | 'investor';
export const SIGNALS: readonly Signal[] = ['capexOcf', 'deprLoad', 'powerBacklog', 'transformer', 'opposition', 'idle', 'investor'];
export const SIGNAL_LABEL: Record<Signal, string> = {
  capexOcf: 'capex against cash flow', deprLoad: 'depreciation load', powerBacklog: 'GPUs waiting for power',
  transformer: 'transformer lead time', opposition: 'local opposition', idle: 'idle capacity', investor: 'investor reaction',
};

/** What the run knows about each firm from Python's restraint estimates at its as-of date. */
export interface RestraintInputs {
  asOf: string;
  demand?: Estimates['demand'][string];
  investor?: Estimates['investor'][string];
}

const USUAL_QUARTERS = 8;
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Capex/cash-flow ratio r against the firm's usual ratio u: half the relative excess, plus the excess past 100%. */
export function scaleCapexOcf(r: number, u: number): number {
  if (!(u > 0) || !Number.isFinite(r)) return 0;
  return clamp01(0.5 * Math.max(0, r - u) / u + Math.max(0, r - 1));
}

/**
 * Reference figures from filings known at asOf, for quarters up to `last` (memory keys):
 * `capexocf:usual:<id>` mean of AI capex / (operating cash flow − non-AI capex) over the last 8 quarters;
 * `deprload:usual:<id>` mean of depreciation / operating income; `depr0:<id>`, `opinc0:<id>` the last quarter's values.
 * A key is left out when its facts are missing.
 */
export function restraintProfile(data: AsOfData, id: string, last: QuarterKey, aiShare: number): Record<string, number> {
  const out: Record<string, number> = {};
  const v = (m: Metric, q: QuarterKey) => data.fact(id, m, q)?.value;
  const ocfR: number[] = [], dep: number[] = [];
  for (let k = 0; k < USUAL_QUARTERS; k++) {
    const q = addQuarters(last, -k);
    const ocf = v('operatingCashFlow', q), cx = v('capex', q), d = v('depreciation', q), oi = v('operatingIncome', q);
    if (ocf !== undefined && cx !== undefined) {
      const room = ocf - cx * (1 - aiShare);
      if (room > 0) ocfR.push((cx * aiShare) / room);
    }
    if (d !== undefined && oi !== undefined && oi > 0) dep.push(d / oi);
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  if (ocfR.length) out[`capexocf:usual:${id}`] = mean(ocfR);
  if (dep.length) out[`deprload:usual:${id}`] = mean(dep);
  const d0 = v('depreciation', last), oi0 = v('operatingIncome', last);
  if (d0 !== undefined) out[`depr0:${id}`] = d0;
  if (oi0 !== undefined) out[`opinc0:${id}`] = oi0;
  return out;
}

/** Quarterly depreciation of the firm's modelled chip book (straight line over the accounting life). */
export function chipDepreciation(s: EngineState, id: string, p: EngineParams): number {
  const life = param(p, 'gpuAccountingLifeQuarters');
  const quarter = s.grid.quarters[s.q];
  return (s.ledger.sheets[id]?.chipVintages ?? []).reduce((t, v) => {
    const age = s.q - s.grid.quarters.indexOf(v.quarter);
    return t + (v.quarter <= quarter && age < life ? v.costUsd / life : 0);
  }, 0);
}

/** Remember the firm's chip depreciation and rent at the first quarter it decides, the base the load grows from. */
export function noteRestraintStart(s: EngineState, id: string, p: EngineParams): void {
  if (s.memory[`aidepr0:${id}`] === undefined) s.memory[`aidepr0:${id}`] = chipDepreciation(s, id, p);
  if (s.memory[`rent0:${id}`] === undefined) s.memory[`rent0:${id}`] = s.memory[`rent:${id}`] ?? 0;
}

/** Each warning sign for a firm planning `capex` of AI capex this quarter: raw values (with units in SIGNAL_LABEL's
 *  sense) and scaled 0–1. */
export function signalValues(s: EngineState, c: Conditions, p: EngineParams, id: string, capex: number):
  { raw: Record<Signal, number>; scaled: Record<Signal, number>; unmeasured: Signal[] } {
  const m = s.memory;
  const unmeasured: Signal[] = [];
  const raw = {} as Record<Signal, number>, scaled = {} as Record<Signal, number>;
  const set = (k: Signal, r: number, x: number, ok: boolean) => {
    raw[k] = ok && Number.isFinite(r) ? r : 0;
    scaled[k] = ok ? clamp01(x) : 0;
    if (!ok) unmeasured.push(k);
  };
  const opCost = param(p, 'cloudOperatingCostRatio');
  const rent = m[`rent:${id}`] ?? 0, core = m[`corecash:${id}`];
  // Capex against the cash it can draw on: non-AI cash flow after non-AI capex, plus AI rent after operating costs.
  const room = (core ?? 0) + rent * (1 - opCost);
  const usual = m[`capexocf:usual:${id}`];
  const r = room > 0 ? capex / room : Infinity;
  set('capexOcf', r, scaleCapexOcf(r, usual ?? NaN), core !== undefined && usual !== undefined && room > 0);

  const d0 = m[`depr0:${id}`], oi0 = m[`opinc0:${id}`], usualD = m[`deprload:usual:${id}`];
  const dAi = chipDepreciation(s, id, p) - (m[`aidepr0:${id}`] ?? chipDepreciation(s, id, p));
  const dRent = (rent - (m[`rent0:${id}`] ?? rent)) * (1 - opCost);
  const load = d0 !== undefined && oi0 !== undefined ? (d0 + dAi) / Math.max(1, oi0 + dRent - dAi) : NaN;
  set('deprLoad', load, (load - (usualD ?? NaN)) / (usualD ?? NaN), Number.isFinite(load) && usualD !== undefined && usualD > 0);

  const on = s.power ? energisedMw(s, id, s.q) : 0;
  const stuck = s.power?.stuckMw[id] ?? 0;
  const backlog = on > 0 ? stuck / on : stuck > 0 ? 1 : 0;
  set('powerBacklog', backlog, backlog / param(p, 'powerBacklogFullShare'), true);

  const weeks = c.transformerLeadWeeks?.values[s.q];
  const calm = param(p, 'transformerCalmWeeks'), bust = param(p, 'transformerBustWeeks');
  set('transformer', weeks ?? 0, ((weeks ?? 0) - calm) / (bust - calm), weeks !== undefined);

  const opp = c.dcOppositionUsd?.values[s.q];
  set('opposition', opp ?? 0, (opp ?? 0) / param(p, 'oppositionFullUsd'), opp !== undefined);

  // Idle capacity: the share of the firm's rentable chip capacity (chips bought within their accounting life, at the
  // rent each dollar of AI capex earns a quarter) that last quarter's rent did not use.
  const life = param(p, 'gpuAccountingLifeQuarters');
  const from = addQuarters(s.grid.quarters[s.q], -life);
  const chips = (s.ledger.sheets[id]?.chipVintages ?? []).reduce((t, v) => (v.quarter >= from ? t + v.costUsd : t), 0);
  const capacityRent = chips / param(p, 'chipShareOfAiCapex') / param(p, 'capexPerQuarterlyRentUsd');
  const idle = capacityRent > 0 ? Math.max(0, 1 - rent / capacityRent) : 0;
  set('idle', idle, idle / param(p, 'idleFullShare'), capacityRent > 0);

  const inv = s.restraint?.investor?.[id];
  const measured = inv !== undefined && inv.method === 'event study';
  set('investor', inv?.beta ?? 0, -(inv?.beta ?? 0) / param(p, 'investorBetaFull'), measured);
  return { raw, scaled, unmeasured };
}

/** Each firm's share of the firms' chip capacity bought within the economic life, as of quarter index `qi`. */
function capacityShare(s: EngineState, firms: readonly string[], qi: number, p: EngineParams | undefined): Record<string, number> {
  const q = s.grid.quarters[Math.max(0, qi)];
  const life = p ? param(p, 'gpuEconomicLifeQuarters') : Infinity;
  const from = Number.isFinite(life) ? addQuarters(q, -life) : '';
  const cap = Object.fromEntries(firms.map(f => [f, (s.ledger.sheets[f]?.chipVintages ?? [])
    .reduce((t, v) => (v.quarter <= q && v.quarter >= from ? t + v.costUsd : t), 0)]));
  const tot = Object.values(cap).reduce((a, b) => a + b, 0);
  return Object.fromEntries(firms.map(f => [f, tot > 0 ? cap[f] / tot : 1 / firms.length]));
}

/**
 * How much of the market is still up for grabs for `id` (0–1): the mean of how fast capacity shares among `firms` moved
 * over the last 4 quarters (half the sum of absolute changes ÷ shareSwingFull), the share of the labs' compute need not
 * under contract last quarter, and how far the firm trails the leader (1 − own share / leader's share).
 */
export function contestedness(s: EngineState, id: string, firms: readonly string[], p?: EngineParams):
  { value: number; swing: number; uncontracted: number; gap: number } {
  const now = capacityShare(s, firms, s.q, p), then = capacityShare(s, firms, s.q - 4, p);
  const moved = firms.reduce((t, f) => t + Math.abs(now[f] - then[f]), 0) / 2;
  const swing = clamp01(moved / (p ? param(p, 'shareSwingFull') : 0.1));
  const uncontracted = clamp01(s.memory.uncontracted ?? (p ? param(p, 'uncontractedDefault') : 0.5));
  const leader = Math.max(...firms.map(f => now[f]));
  const gap = leader > 0 ? clamp01(1 - (now[id] ?? 0) / leader) : 0;
  return { value: (swing + uncontracted + gap) / 3, swing, uncontracted, gap };
}

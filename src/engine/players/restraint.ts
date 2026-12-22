// Hyperscaler restraint (design 2026-12-19 §5.3, §5.4): the warning signs of getting caught out and how contested the
// market still is, per firm and quarter. Each sign is scaled to 0–1 (the full-scale values are labelled assumptions in
// config/engine-params.json); a sign whose inputs are missing is 0 and listed as unmeasured, never NaN.
import { chipShareOfCapex } from '../layers/chips';
import { exposure } from '../politics/effects';
import type { AsOfData } from '../asof';
import type { EquityEstimate, Estimates } from '../estimates';
import { addQuarters } from '../../data/quarters';
import type { Metric, QuarterKey } from '../../data/schema';
import type { EngineState } from '../init';
import { param } from '../params';
import { energisedMw } from '../power/sites';
import type { Conditions, EngineParams } from '../types';

import { type Signal, SIGNALS } from './signal-labels';
export { type Signal, SIGNALS, SIGNAL_LABEL } from './signal-labels';

/** A warning sign's raw value in words, e.g. "capex 104% of cash flow". */
export function signalLine(k: Signal, raw: number): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  switch (k) {
    case 'capexOcf': return `capex ${pct(raw)} of cash flow`;
    case 'deprLoad': return `depreciation ${pct(raw)} of operating income`;
    case 'powerBacklog': return `${pct(raw)} of the fleet waiting for power`;
    case 'transformer': return `transformer lead time ${Math.round(raw)} weeks`;
    case 'opposition': return `${Math.round(raw * 100)}% of planned power facing pauses, conditions or local opposition`;
    case 'idle': return `${pct(raw)} of capacity idle`;
    case 'investor': return `investor reaction ${raw.toFixed(2)} per unit of capex surprise`;
  }
}

/** What the run knows about each firm from Python's restraint estimates at its as-of date. */
export interface RestraintInputs {
  asOf: string;
  demand?: Estimates['demand'][string];
  investor?: Estimates['investor'][string];
  equity?: EquityEstimate;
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

/**
 * Reported chip spend by quarter before the run (memory `aicaphist:<id>:<quarter>` = reported capex × `chipPerCapex`),
 * for the `n` quarters up to `last`, and `aicaphist:n:<id>` the number found. Contestedness reads these as the firm's
 * own capacity history, since the opening fleet on the books is split by a single quarter's capex.
 */
export function chipSpendHistory(data: AsOfData, id: string, last: QuarterKey, chipPerCapex: number, n: number): Record<string, number> {
  const out: Record<string, number> = {};
  let found = 0;
  for (let k = 0; k < n; k++) {
    const q = addQuarters(last, -k);
    const cx = data.fact(id, 'capex', q)?.value;
    if (cx !== undefined && cx > 0) { out[`aicaphist:${id}:${q}`] = cx * chipPerCapex; found++; }
  }
  out[`aicaphist:n:${id}`] = found;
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

/** Remember the firm's chip depreciation at the first quarter it decides, and its rent at the first quarter rent is
 *  known: the bases the signs grow from (reported cash flow and operating income already hold the rent of then). */
export function noteRestraintStart(s: EngineState, id: string, p: EngineParams): void {
  if (s.memory[`aidepr0:${id}`] === undefined) s.memory[`aidepr0:${id}`] = chipDepreciation(s, id, p);
  if (s.memory[`rent0:${id}`] === undefined && s.memory[`rent:${id}`] !== undefined) s.memory[`rent0:${id}`] = s.memory[`rent:${id}`];
}

/** The test-only floor on every warning sign this quarter (run.ts Scenario.signalFloor); 0 without one. */
export function signalFloor(s: EngineState): number {
  const f = s.scenario?.signalFloor;
  return f && (f.until === undefined || s.grid.quarters[s.q] <= f.until) ? f.value : 0;
}

/** Each warning sign for a firm planning `capex` of AI capex this quarter: raw values (with units in SIGNAL_LABEL's
 *  sense) and scaled 0–1. */
export function signalValues(s: EngineState, c: Conditions, p: EngineParams, id: string, capex: number):
  { raw: Record<Signal, number>; scaled: Record<Signal, number>; unmeasured: Signal[] } {
  const m = s.memory;
  const unmeasured: Signal[] = [];
  const raw = {} as Record<Signal, number>, scaled = {} as Record<Signal, number>;
  const floor = signalFloor(s);
  const set = (k: Signal, r: number, x: number, ok: boolean) => {
    raw[k] = ok && Number.isFinite(r) ? r : 0;
    scaled[k] = Math.max(floor, ok ? clamp01(x) : 0);
    if (!ok) unmeasured.push(k);
  };
  const opCost = param(p, 'cloudOperatingCostRatio');
  const rent = m[`rent:${id}`] ?? 0, core = m[`corecash:${id}`];
  // Capex against the cash it can draw on: reported operating cash flow after non-AI capex (which already holds the AI
  // rent of then), plus the growth of AI rent since, after operating costs.
  const dRent = (rent - (m[`rent0:${id}`] ?? rent)) * (1 - opCost);
  const room = (core ?? 0) + dRent;
  const usual = m[`capexocf:usual:${id}`];
  const r = room > 0 ? capex / room : Infinity;
  set('capexOcf', r, scaleCapexOcf(r, usual ?? NaN), core !== undefined && usual !== undefined && room > 0);

  const d0 = m[`depr0:${id}`], oi0 = m[`opinc0:${id}`], usualD = m[`deprload:usual:${id}`];
  const dAi = chipDepreciation(s, id, p) - (m[`aidepr0:${id}`] ?? chipDepreciation(s, id, p));
  const load = d0 !== undefined && oi0 !== undefined ? (d0 + dAi) / Math.max(1, oi0 + dRent - dAi) : NaN;
  set('deprLoad', load, (load - (usualD ?? NaN)) / (usualD ?? NaN), Number.isFinite(load) && usualD !== undefined && usualD > 0);

  const on = s.power ? energisedMw(s, id, s.q) : 0;
  const stuck = s.power?.stuckMw[id] ?? 0;
  const backlog = on > 0 ? stuck / on : stuck > 0 ? 1 : 0;
  set('powerBacklog', backlog, backlog / param(p, 'powerBacklogFullShare'), true);

  const weeks = c.transformerLeadWeeks?.values[s.q];
  const calm = param(p, 'transformerCalmWeeks'), bust = param(p, 'transformerBustWeeks');
  set('transformer', weeks ?? 0, ((weeks ?? 0) - calm) / (bust - calm), weeks !== undefined);

  // Opposition (politics design 2026-12-19 §7): the share of the firm's planned power facing pauses, conditions or
  // local blocks and delays, from the politics step; not measured where politics is not modelled.
  const opp = s.politics ? exposure(s, id, p) : 0;
  set('opposition', opp, opp, s.politics !== undefined);

  // Idle capacity: the share of the firm's rentable chip capacity (chips bought within their accounting life, at the
  // rent each dollar of AI capex earns a quarter) that last quarter's rent did not use.
  const life = param(p, 'gpuAccountingLifeQuarters');
  const from = addQuarters(s.grid.quarters[s.q], -life);
  const chips = (s.ledger.sheets[id]?.chipVintages ?? []).reduce((t, v) => (v.quarter >= from ? t + v.costUsd : t), 0);
  const capacityRent = chips / chipShareOfCapex(s, id, p) / param(p, 'capexPerQuarterlyRentUsd');
  const idle = capacityRent > 0 ? Math.max(0, 1 - rent / capacityRent) : 0;
  set('idle', idle, idle / param(p, 'idleFullShare'), capacityRent > 0 && m[`rent:${id}`] !== undefined);

  const inv = s.restraint?.investor?.[id];
  const measured = inv !== undefined && inv.method === 'event study';
  set('investor', inv?.beta ?? 0, -(inv?.beta ?? 0) / param(p, 'investorBetaFull'), measured);
  return { raw, scaled, unmeasured };
}

const HISTORY_MAX_QUARTERS = 200;

/** Each firm's share of the firms' chip capacity bought within the economic life, as of quarter index `qi`. */
function capacityShare(s: EngineState, firms: readonly string[], qi: number, p: EngineParams | undefined): Record<string, number> {
  const q = s.grid.quarters[Math.max(0, qi)];
  const life = p ? param(p, 'gpuEconomicLifeQuarters') : Infinity;
  const from = Number.isFinite(life) ? addQuarters(q, -life) : '';
  const span = Number.isFinite(life) ? life : HISTORY_MAX_QUARTERS;
  // Chips bought in the run, plus reported chip spend before it; the opening fleet split (modelled vintages) stands in
  // only for a firm with no reported history.
  const cap = Object.fromEntries(firms.map(f => {
    const hist = (s.memory[`aicaphist:n:${f}`] ?? 0) > 0;
    // Reported history counts chips at chipShareOfAiCapex, so chips bought in the run are put on the same spend basis.
    const basis = p ? param(p, 'chipShareOfAiCapex') / chipShareOfCapex(s, f, p) : 1;
    let t = basis * (s.ledger.sheets[f]?.chipVintages ?? [])
      .reduce((a, v) => (v.quarter <= q && v.quarter >= from && !(hist && v.modelled) ? a + v.costUsd : a), 0);
    if (hist) for (let k = 0; k <= span; k++) t += s.memory[`aicaphist:${f}:${addQuarters(q, -k)}`] ?? 0;
    return [f, t];
  }));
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

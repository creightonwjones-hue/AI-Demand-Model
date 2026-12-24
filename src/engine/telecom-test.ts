// Telecom bust test (step 4 of the plan after BIS WP 1367, 2026-12-23): do the model's own rules, unchanged, reproduce the
// 1998–2004 telecom equipment boom and bust? A report only: nothing here feeds the forecast or its calibration.
//
// Part 1 feeds US telecom revenue to the hyperscaler spending rule (demand-pull.ts and capexOptions). The caution theories
// are off: their size was fitted to the telecom and shale busts, so leaving them on would test the fit against itself.
// Cash never binds in it.
// Part 2 gives the whole model AI demand that stops growing the way telecom revenue did.
// Part 3 asks the rating ladder (credit-rating.ts) which carriers lenders would have cut off on their accounts for 2000.
import type { BuildData } from './asof';
import { asOfView } from './asof';
import { buildConditions } from './conditions';
import { gradeOf, type Grade } from './credit-rating';
import { justifiedCapex, noteDemand } from './demand-pull';
import { makeGrid } from './grid';
import type { EngineState } from './init';
import { overExtrapolationFor, updateExpectation } from './layers/clouds';
import { param } from './params';
import { CAPEX_OPTIONS, capexOptions, type HyperscalerContext } from './players/hyperscalers';
import { SIGNALS } from './players/restraint';
import { runOnePath } from './run';
import type { Conditions, EngineParams, Theories } from './types';

export interface TelecomRow { series: string; period: string; value: number }
export interface Bust { peak: string; rise: number; fall4: number; fall8: number; fall: number; trough: string }

const QUARTERS_PER_YEAR = 4;
export const TELECOM_QUARTERS: readonly string[] = Array.from({ length: 28 }, (_, i) => `${1998 + Math.floor(i / 4)}Q${(i % 4) + 1}`);
/** The quarter equipment sales peaked; part 2 lines the AI path up with it. */
export const TELECOM_PEAK = '2000Q3';

export function parseTelecom(csv: string): TelecomRow[] {
  return csv.trim().split('\n').slice(1).map(l => { const [series, period, value] = l.split(','); return { series, period, value: Number(value) }; });
}

/** A series by quarter, 1998Q1–2004Q4. */
export function quarterly(rows: TelecomRow[], series: string): number[] {
  const m = new Map(rows.filter(r => r.series === series).map(r => [r.period, r.value]));
  return TELECOM_QUARTERS.map(q => { const v = m.get(q); if (v === undefined) throw new Error(`telecom test: ${series} ${q} missing`); return v; });
}

/**
 * Annual revenue as a smooth quarterly level from 1997Q4 (one quarter early, for a first growth rate): log-linear between
 * mid-years, so turning points are only good to
 * about half a year. Years a series lacks are extended with the growth of household telecom spending.
 */
export function demandLevel(rows: TelecomRow[], series: string): number[] {
  const of = (s: string) => Object.fromEntries(rows.filter(r => r.series === s).map(r => [Number(r.period), r.value])) as Record<number, number>;
  const a = of(series), h = of('household-telecom-spending');
  for (let y = 1998; y >= 1997; y--) a[y] ??= a[y + 1] * h[y] / h[y + 1];
  for (let y = 1999; y <= 2005; y++) a[y] ??= a[y - 1] * h[y] / h[y - 1];
  return ['1997Q4', ...TELECOM_QUARTERS].map(q => {
    const mid = Number(q.slice(0, 4)) + (Number(q[5]) - 0.5) / QUARTERS_PER_YEAR - 0.5, y = Math.floor(mid), f = mid - y;
    return Math.exp((1 - f) * Math.log(a[y]) + f * Math.log(a[y + 1]));
  });
}

/** Peak (up to `lastPeak`), falls 4 and 8 quarters later, and the deepest fall after it. Falls are shares of the peak. */
export function bustShape(path: number[], quarters: readonly string[], lastPeak: string): Bust {
  const end = quarters.indexOf(lastPeak) + 1, i = path.indexOf(Math.max(...path.slice(0, end))), top = path[i];
  const after = path.slice(i), low = Math.min(...after), fall = (k: number) => (i + k < path.length ? 1 - path[i + k] / top : NaN);
  return { peak: quarters[i], rise: top / path[0] - 1, fall4: fall(4), fall8: fall(8), fall: 1 - low / top, trough: quarters[i + after.indexOf(low)] };
}

export function withoutTheories(th: Theories, ...keys: string[]): Theories {
  const t = structuredClone(th) as unknown as { theories: Record<string, { enabled: boolean }> };
  for (const k of keys) t.theories[k].enabled = false;
  return t as unknown as Theories;
}

const FIRM = 'amazon'; // any hyperscaler id: only names the caution scale, which is off
const no = NaN;

/** The hyperscaler spending rule run on a demand path (one quarter longer than `quarters`, starting a quarter early); the most
 *  likely choice each quarter. `known`: spending already reported, at least the first quarter; the rule takes over after it. */
export function carrierSpending(demand: number[], known: number | number[], params: EngineParams, th: Theories,
  quarters: readonly string[] = TELECOM_QUARTERS): number[] {
  const reported = typeof known === 'number' ? [known] : known;
  const rules = withoutTheories(th, 'realOptions', 'caughtOut');
  const s = { q: 0, grid: { quarters }, memory: { 'pull:level': demand[0] }, expectations: { [FIRM]: demand[1] / demand[0] - 1 }, theories: rules } as unknown as EngineState;
  const c = { aiSpend: { firstHistory: quarters[0] } } as unknown as Conditions;
  const out: number[] = [];
  let capex = reported[0];
  for (let i = 0; i < quarters.length; i++) {
    s.q = i;
    if (i < reported.length) capex = reported[i];
    if (i > 0) s.memory[`aicapex:${FIRM}`] = out[i - 1];
    noteDemand(s, c, demand[i + 1], params);
    if (i > 0) updateExpectation(s, FIRM, demand[i + 1] / demand[i] - 1, params);
    out.push(capex);
    const need = (justifiedCapex(s, FIRM, capex) ?? capex) * (1 + s.expectations[FIRM]) * overExtrapolationFor(s, FIRM, params);
    const ctx = { id: FIRM, lastCapex: capex, need, rent: 0, core: capex * 10, cash: 0, debt: 0, ebitda: capex * 40, leverageTarget: no, q: no, fcfMargin: no,
      debtRatePerQuarter: 0.02, equityRatePerQuarter: 0.03, chipBudget: 0, customShare: 0, hasPartner: false, nvPriceIndex: 1, fill: 1, contest: 0, premium: null,
      signals: { scaled: Object.fromEntries(SIGNALS.map(k => [k, 0])), unmeasured: [] }, ocfRoom: 0, ocfUsual: no, signalFloor: 0 } as unknown as HyperscalerContext;
    const u = capexOptions(ctx, 0, params, rules).map(o => o.utility);
    capex *= 1 + CAPEX_OPTIONS[u.indexOf(Math.max(...u))];
  }
  return out;
}

/** Part 2: AI spending is held to telecom's growth path from `stop` on (telecom's quarter after its peak = `stop`). */
export function aiWithTelecomDemand(build: BuildData, params: EngineParams, th: Theories, demand: number[], asOf: string, start: string, stop: string) {
  const grid = makeGrid(), conditions = structuredClone(buildConditions(asOfView(build, asOf), grid, asOf));
  const i0 = grid.idx(stop), j0 = TELECOM_QUARTERS.indexOf(TELECOM_PEAK) + 1, v = conditions.aiSpend.values;
  for (let i = i0; i < v.length; i++) v[i] = v[i0 - 1] * demand[Math.min(demand.length - 1, j0 + 1 + i - i0)] / demand[j0];
  const run = runOnePath({ build, params, asOf, start, theories: th, conditions });
  const from = grid.idx(start), quarters = grid.quarters.slice(from);
  return { quarters, revenue: run.nvidia.slice(from).map(q => q.revenue),
    fails: run.events.filter(e => e.kind === 'default').map(e => `${e.entityId} ${e.quarter}`), invariantErrors: run.invariantErrors };
}

export interface CarrierCheck { carrier: string; failed: string; multiple: number | null; grade: Grade; cutOff: boolean; right: boolean }

/** Debt ÷ yearly operating cash flow through the model's ladder. `multiple` is null when cash flow is negative. "Right"
 *  means a carrier that failed was cut off, or one that survived was not. No quoted fields in the file. */
export function carrierChecks(csv: string, p: EngineParams): CarrierCheck[] {
  return csv.trim().split('\n').slice(1).map(l => {
    const [carrier, failed, , debt, cash] = l.split(',');
    const m = Number(cash) > 0 ? Number(debt) / Number(cash) : Infinity, g = gradeOf(m, 0, p);
    return { carrier, failed, multiple: Number.isFinite(m) ? m : null, grade: g.grade, cutOff: !g.lendable, right: (failed !== '') === !g.lendable };
  });
}

export function telecomReport(build: BuildData, params: EngineParams, th: Theories, rows: TelecomRow[], asOf: string, start: string) {
  const shipments = quarterly(rows, 'equipment-shipments'), orders = quarterly(rows, 'equipment-orders');
  const total = demandLevel(rows, 'telecom-revenue');
  const at = (p: number[]) => bustShape(p, TELECOM_QUARTERS, '2001Q4');
  const longLife = { ...params, gpuEconomicLifeQuarters: { ...params.gpuEconomicLifeQuarters, value: 40 } } as EngineParams;
  const rule = (d: number[], p = params, t = th) => at(carrierSpending(d, shipments[0], p, t));
  const path = carrierSpending(total, shipments[0], params, th);
  const ai = (t: Theories) => {
    const r = aiWithTelecomDemand(build, params, t, total, asOf, start, '2027Q3');
    return { ...r, bust: bustShape(r.revenue, r.quarters, '2028Q2') };
  };
  return {
    actual: { shipments: at(shipments), orders: at(orders) },
    rule: { main: at(path), wiredOnly: rule(demandLevel(rows, 'wired-revenue')), households: rule(demandLevel(rows, 'household-telecom-spending')),
      tenYearLife: rule(total, longLife), beforeDemandAnchor: rule(total, params, withoutTheories(th, 'demandAnchor')) },
    paths: { quarters: TELECOM_QUARTERS, shipments, model: path },
    wholeModel: { cautionOn: ai(th), cautionOff: ai(withoutTheories(th, 'realOptions', 'caughtOut')) },
  };
}

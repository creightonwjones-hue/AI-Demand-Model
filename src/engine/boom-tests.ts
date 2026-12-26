// Two checks on the spending rule (2026-12-24). A report only: nothing here feeds the forecast or its calibration.
//
// 1. True forecast: would the model have seen the telecom bust coming, knowing only the figures up to a given year? Demand
//    after that is forecast the way the model forecasts AI demand (trend-decay in conditions.ts, same settings).
// 2. False alarms: the same question asked from every possible start in three booms (boom-tests.csv).
//
// Fixed before any result was seen: a crash is spending at least 20% below its highest point since the start date, within
// 12 quarters; all settings are the model's own. Caution theories are off, as in the telecom test.
import { companyErrors, industryErrors, measuredBand, type Grower, type HistoryRow } from './demand-errors';
import { param } from './params';
import { carrierSpending, quarterly, TELECOM_QUARTERS, withoutTheories, type TelecomRow } from './telecom-test';
import type { EngineParams, Theories } from './types';

export const CRASH = 0.2, WITHIN = 12;
const YEAR = 4;
export const CASES = ['cloud', 'aws', 'online-shopping', 'mobile'] as const;

export interface Series { quarters: string[]; demand: number[]; buying: number[] }

/** How a forecaster expects growth to go on: the model's setting, the latest pace for ever, or slowing to the economy's. */
export type Outlook = 'model' | 'pace-continues' | 'slows-to-economy';
const ECONOMY = 0.0125; // US nominal GDP grew about 5% a year (FRED GDP, 1990–2025)

/** Trend-decay forecast: `steps` levels after `last`, starting at log growth `g0` a quarter. */
export function forecast(last: number, g0: number, steps: number, p: EngineParams, outlook: Outlook = 'model'): number[] {
  const g = outlook === 'pace-continues' ? g0 : Math.log(1 + (outlook === 'model' ? param(p, 'aiSpendLongRunQuarterlyGrowth') : ECONOMY));
  const decay = 0.5 ** (1 / param(p, 'aiSpendGrowthHalfLifeQuarters'));
  let cum = 0;
  return Array.from({ length: steps }, (_, i) => { cum += g + (g0 - g) * decay ** (i + 1); return last * Math.exp(cum); });
}

/** Deepest fall below the running peak, from index `from` on, over WITHIN quarters. */
/** At least CRASH deep; the margin keeps a cut of exactly 20% (one of the rule's choices) from being lost to rounding. */
export const isCrash = (fall: number): boolean => fall >= CRASH - 1e-9;

export function deepestFall(path: number[], from: number): number {
  let top = 0, fall = 0;
  for (const v of path.slice(from, from + WITHIN + 1)) { top = Math.max(top, v); fall = Math.max(fall, 1 - v / top); }
  return fall;
}

/** Average of the last four quarters: removes seasons and one-off purchases. */
const smooth = (v: number[]) => v.slice(YEAR - 1).map((_, i) => v.slice(i, i + YEAR).reduce((a, b) => a + b, 0) / YEAR);

/** One boom: quarters where both series exist, demand starting one quarter earlier than spending. */
export function boom(rows: TelecomRow[], name: string): Series {
  const get = (s: string) => {
    const r = rows.filter(x => x.series === `${name}-${s}`), v = smooth(r.map(x => x.value));
    return new Map(r.slice(YEAR - 1).map((x, i) => [x.period, v[i]]));
  };
  const d = get('demand'), b = get('buying'), dq = [...d.keys()];
  const quarters = [...b.keys()].filter(q => dq.indexOf(q) > 0);
  return { quarters, buying: quarters.map(q => b.get(q)!), demand: [d.get(dq[dq.indexOf(quarters[0]) - 1])!, ...quarters.map(q => d.get(q)!)] };
}

/** What demand turns out to be against its forecast, `ahead` quarters out and `shift` half-widths from the middle. */
export type Band = (shift: number, ahead: number, p: EngineParams) => number;
/** The model's own, assumed. */
const assumed: Band = (shift, ahead, p) => Math.exp(shift * (param(p, 'aiSpendRangeLogA') + param(p, 'aiSpendRangeLogB') * ahead));

export interface Call { from: string; predicted: number; real: number }

/** The AI forecast compares with 2025Q2, the first quarter with measured demand growth: four quarters before its last report. */
export const RECENT_BASE = 4;

/** Every start with at least four quarters behind it and WITHIN ahead. `outlook` 'known': demand turned out as it did.
 *  `recentBase`: the rule compares with four quarters before the start, as the AI forecast does, not with the boom's beginning. */
export function calls(whole: Series, p: EngineParams, th: Theories, outlook: Outlook | 'known', recentBase = false, shift = 0, band = assumed): Call[] {
  const out: Call[] = [];
  for (let start = YEAR; start + WITHIN < whole.quarters.length; start++) {
    const cut = recentBase ? start - RECENT_BASE : 0, o = start - cut;
    const s = { quarters: whole.quarters.slice(cut), buying: whole.buying.slice(cut), demand: whole.demand.slice(cut) };
    const seen = s.demand.slice(0, o + 2);
    const demand = outlook === 'known' ? s.demand.slice(0, o + WITHIN + 2)
      : [...seen, ...forecast(seen[o + 1], Math.log(seen[o + 1] / seen[o]), WITHIN, p, outlook).map((v, i) => v * band(shift, i + 1, p))];
    const path = carrierSpending(demand, s.buying.slice(0, o + 1), p, th, s.quarters.slice(0, o + WITHIN + 1));
    out.push({ from: s.quarters[o], predicted: deepestFall(path, o), real: deepestFall(s.buying, o) });
  }
  return out;
}

export function score(c: Call[]) {
  const n = (f: (x: Call) => boolean) => c.filter(f).length, said = (x: Call) => isCrash(x.predicted), was = (x: Call) => isCrash(x.real);
  return { starts: c.length, crashes: n(was), caught: n(x => was(x) && said(x)), calm: n(x => !was(x)), falseAlarms: n(x => !was(x) && said(x)) };
}

/** Telecom known only to the end of `year`: annual revenue, equipment shipments; the rest forecast. `shift` moves the demand
 *  path by that many half-widths of the model's own uncertainty band. */
export function telecomForecast(rows: TelecomRow[], year: number, p: EngineParams, th: Theories, outlook: Outlook, shift = 0, band = assumed): number[] {
  const of = (s: string) => new Map(rows.filter(r => r.series === s).map(r => [Number(r.period), r.value]));
  const a = of('telecom-revenue'), h = of('household-telecom-spending');
  for (let y = 1998; y >= 1997; y--) if (!a.has(y)) a.set(y, a.get(y + 1)! * h.get(y)! / h.get(y + 1)!);
  const g0 = Math.log(a.get(year)! / a.get(year - 1)!) / YEAR;
  // A year's average is its level at mid-year, half a quarter before the middle of Q3.
  const known = ['1997Q4', ...TELECOM_QUARTERS].flatMap(q => {
    const mid = Number(q.slice(0, 4)) + (Number(q[5]) - 0.5) / YEAR - 0.5, y = Math.floor(mid);
    return mid >= year ? [] : [Math.exp((1 - mid + y) * Math.log(a.get(y)!) + (mid - y) * Math.log(a.get(y + 1)!))];
  });
  const last = known[known.length - 1] * Math.exp(g0);
  const rest = [last, ...forecast(last, g0, TELECOM_QUARTERS.length - known.length, p, outlook)];
  const origin = TELECOM_QUARTERS.indexOf(`${year}Q4`);
  const demand = [...known, ...rest].map((v, i) => {
    const ahead = i - 1 - origin;
    return ahead > 0 ? v * band(shift, ahead, p) : v;
  });
  return carrierSpending(demand, quarterly(rows, 'equipment-shipments').slice(0, origin + 1), p, th);
}

const Z90 = 1.2816;
/** Standard normal quantiles at 2.5%, 7.5% … 97.5%, in half-widths of a band read as 80% wide (an assumption). */
const SHIFTS = [-1.96, -1.4395, -1.1503, -0.9346, -0.7554, -0.5978, -0.4538, -0.3186, -0.1891, -0.0627,
  0.0627, 0.1891, 0.3186, 0.4538, 0.5978, 0.7554, 0.9346, 1.1503, 1.4395, 1.96].map(z => z / Z90);

/** Crash chance at each start with the model's own demand forecast and uncertainty: the average over calm and over crash starts. */
function chances(s: Series, p: EngineParams, th: Theories, band = assumed) {
  const runs = SHIFTS.map(z => calls(s, p, th, 'model', true, z, band));
  const at = runs[0].map((c, i) => ({ crash: isCrash(c.real), chance: runs.filter(r => isCrash(r[i].predicted)).length / runs.length }));
  const mean = (want: boolean) => { const v = at.filter(x => x.crash === want).map(x => x.chance); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  return { calm: mean(false), beforeCrash: mean(true) };
}

/** Series left out when measuring the errors used on a boom, so that it is never judged by its own history. */
const OWN: Record<string, string[]> = { telecom: ['telecom-revenue', 'household-telecom', 'wireless', 'phones'], cloud: ['hosting', 'aws'],
  aws: ['hosting', 'aws'], 'online-shopping': ['ecommerce'], mobile: ['wireless', 'household-telecom', 'phones'] };

export function boomReport(telecom: TelecomRow[], booms: TelecomRow[], p: EngineParams, th: Theories, history: HistoryRow[], growers: Grower[]) {
  const measured = (c: string): Band => { const e = industryErrors(history, p, forecast, OWN[c]); return (z, h) => measuredBand(e, z, h); };
  const outlooks: Outlook[] = ['model', 'pace-continues', 'slows-to-economy'];
  const shipments = quarterly(telecom, 'equipment-shipments');
  const trueForecast = [1999, 2000, 2001].map(year => {
    const o = TELECOM_QUARTERS.indexOf(`${year}Q4`);
    return { knownTo: `${year}Q4`, real: deepestFall(shipments, o),
      predicted: Object.fromEntries(outlooks.map(x => [x, deepestFall(telecomForecast(telecom, year, p, th, x), o)])),
      crashChanceMeasured: SHIFTS.filter(z => isCrash(deepestFall(telecomForecast(telecom, year, p, th, 'model', z, measured('telecom')), o))).length / SHIFTS.length,
      crashChance: Object.fromEntries(outlooks.map(x => [x, SHIFTS.filter(z => isCrash(deepestFall(telecomForecast(telecom, year, p, th, x, z), o))).length / SHIFTS.length])) };
  });
  const noMemory = withoutTheories(th, 'overbuildMemory');
  const views = ['known', ...outlooks] as const;
  const falseAlarms = Object.fromEntries(CASES.map(c => {
    const s = boom(booms, c);
    return [c, { from: s.quarters[0], to: s.quarters[s.quarters.length - 1],
      demandGrowth: s.demand[s.demand.length - 1] / s.demand[0], buyingGrowth: s.buying[s.buying.length - 1] / s.buying[0],
      scores: Object.fromEntries(views.map(v => [v, score(calls(s, p, th, v))])),
      recentBase: Object.fromEntries(views.map(v => [v, score(calls(s, p, th, v, true))])),
      recentBaseNoMemory: Object.fromEntries(views.map(v => [v, score(calls(s, p, noMemory, v, true))])),
      crashChance: chances(s, p, th), crashChanceMeasured: chances(s, p, th, measured(c)), calls: calls(s, p, th, 'model', true) }];
  }));
  const demandErrors = { industries: industryErrors(history, p, forecast), fastIndustries: industryErrors(history, p, forecast, [], 0.5),
    companies: companyErrors(growers, p, forecast), techCompanies: companyErrors(growers.filter(g => g.tech), p, forecast),
    fastTech: companyErrors(growers.filter(g => g.tech && g.growth >= 0.25), p, forecast) };
  return { crash: CRASH, within: WITHIN, trueForecast, falseAlarms, demandErrors };
}

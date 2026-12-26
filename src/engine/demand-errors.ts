// How wrong the model's demand forecast (trend-decay, boom-tests.ts `forecast`) would have been in the past (2026-12-26). A
// report only. Two groups, chosen by growth alone, never by how things turned out:
//
// - Industries: every year in which one of 13 US customer-spending series grew at least 10% (demand-history.csv).
// - Fast companies: every quarter in which a US-listed company's sales were at a record of at least $25M, had at least doubled
//   in a year, and had grown 10–150% in each of the last four quarters (fast-growers.csv; SEC XBRL frames 2009–2026).
//
// Errors are log(real ÷ forecast): below 0 the forecast was too high.
import type { EngineParams } from './types';

export interface HistoryRow { series: string; year: number; value: number }
export interface Grower { company: string; tech: boolean; quarter: string; revenue: number; growth: number; after: Record<number, number> }
export type Forecast = (last: number, g0: number, steps: number, p: EngineParams) => number[];

const YEAR = 4;
export const HORIZONS = [4, 8, 12] as const;
export const MIN_GROWTH = 0.1;

export const parseHistory = (csv: string): HistoryRow[] => csv.trim().split('\n').slice(1).map(l => {
  const [series, year, value] = l.split(','); return { series, year: Number(year), value: Number(value) }; });

/** Computers, chips, communication equipment and software by SEC industry code. */
const isTech = (sic: number) => (sic >= 7370 && sic <= 7379) || (sic >= 3570 && sic <= 3579) || [3661, 3663, 3669, 3672, 3674, 3677, 3678, 3679].includes(sic);

export const parseGrowers = (csv: string): Grower[] => csv.trim().split('\n').slice(1).map(l => {
  const [, company, sic, quarter, revenue, growth, ...after] = l.split(',');
  return { company, tech: isTech(Number(sic)), quarter, revenue: Number(revenue), growth: Number(growth),
    after: Object.fromEntries([1, 4, 8, 12].flatMap((n, i) => (after[i] ? [[n, Number(after[i])]] : []))) };
});

export function quantile(v: number[], q: number): number {
  const s = [...v].sort((a, b) => a - b), x = q * (s.length - 1), i = Math.floor(x);
  return s[i] + (x - i) * (s[Math.min(i + 1, s.length - 1)] - s[i]);
}

export interface Spread { n: number; low: number; mid: number; high: number; above: number }
const spread = (v: number[]): Spread => ({ n: v.length, low: quantile(v, 0.1), mid: quantile(v, 0.5), high: quantile(v, 0.9), above: v.filter(x => x > 0).length / v.length });

export function industryErrors(rows: HistoryRow[], p: EngineParams, f: Forecast, without: readonly string[] = [], minGrowth = MIN_GROWTH): Record<number, Spread> {
  const at = new Map(rows.map(r => [`${r.series} ${r.year}`, r.value]));
  return Object.fromEntries(HORIZONS.map(h => [h, spread(rows.flatMap(r => {
    const before = at.get(`${r.series} ${r.year - 1}`), later = at.get(`${r.series} ${r.year + h / YEAR}`);
    if (!before || !later || r.value / before - 1 < minGrowth || without.includes(r.series)) return [];
    return [Math.log(later / f(r.value, Math.log(r.value / before) / YEAR, h, p)[h - 1])];
  }))]));
}

export function companyErrors(rows: Grower[], p: EngineParams, f: Forecast): Record<number, Spread & { real: number; forecast: number }> {
  return Object.fromEntries(HORIZONS.map(h => {
    const v = rows.filter(r => r.after[h]).map(r => ({ real: r.after[h], forecast: f(1, Math.log(1 + r.growth), h, p)[h - 1] }));
    return [h, { ...spread(v.map(x => Math.log(x.real / x.forecast))), real: quantile(v.map(x => x.real), 0.5), forecast: quantile(v.map(x => x.forecast), 0.5) }];
  }));
}

/** Demand relative to its forecast `ahead` quarters out, `shift` half-widths (10%–90%) from the usual outcome. Straight lines
 *  between the measured years, starting from no error at the start and continuing the last slope. */
export function measuredBand(e: Record<number, Spread>, shift: number, ahead: number): number {
  const at = (h: number) => (h === 0 ? 0 : e[h].mid + Math.abs(shift) * (shift < 0 ? e[h].low - e[h].mid : e[h].high - e[h].mid));
  const b = HORIZONS.find(h => ahead <= h) ?? HORIZONS[HORIZONS.length - 1], a = b - YEAR;
  return Math.exp(at(a) + (at(b) - at(a)) * (ahead - a) / YEAR);
}

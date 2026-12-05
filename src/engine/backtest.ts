// Rolling conditional backtest (spec §12): from each origin quarter the engine starts with only what was public 45
// days after the quarter ended, while conditions and deals follow what actually happened later. Each target is scored
// 1–8 quarters ahead against the latest-known actuals, next to three naive benchmarks built from origin-known data.
import type { QuarterKey } from '../data/schema';
import type { BuildData } from './asof';
import { backtestPaths, BACKTEST_TARGETS, DEFAULT_ORIGINS, HORIZONS, type BacktestTarget } from './backtest-paths';
import type { EngineParams, Theories } from './types';

export { asOfFor, BACKTEST_TARGETS, latestBuildDate, type BacktestTarget } from './backtest-paths';

export interface BacktestRow {
  origin: QuarterKey; horizon: number; target: BacktestTarget; quarter: QuarterKey;
  actual: number; model: number; naive: number; drift: number; ets: number;
}
export interface TargetSummary {
  modelMape: number; naiveMape: number; driftMape: number; etsMape: number; beatsAllBenchmarks: boolean; n: number;
}
export interface BacktestReport {
  rows: BacktestRow[];
  summary: Record<BacktestTarget, TargetSummary>;
  /** Rows where the actual direction of change differed from the trend at the origin. */
  turningPoints: BacktestRow[];
  /** Origins whose conditions had no real history yet at the origin (their early path is a backfill). */
  flaggedOrigins: { origin: QuarterKey; conditions: string[] }[];
  standard: 'point-only (ranges scored in phase 6)';
}

/** Holt's linear exponential smoothing; α and β are fitted on `ys` only (grid search on one-step error). */
export function ets(ys: readonly number[], h: number): number[] {
  if (ys.length === 0) return Array(h).fill(0);
  if (ys.length === 1) return Array(h).fill(ys[0]);
  let best = { sse: Infinity, level: ys[ys.length - 1], trend: 0 };
  for (let a = 0.1; a <= 0.951; a += 0.05) for (let b = 0.05; b <= 0.951; b += 0.05) {
    let level = ys[0], trend = ys[1] - ys[0], sse = 0;
    for (let t = 1; t < ys.length; t++) {
      const e = ys[t] - (level + trend);
      sse += e * e;
      const prev = level;
      level = a * ys[t] + (1 - a) * (level + trend);
      trend = b * (level - prev) + (1 - b) * trend;
    }
    if (sse < best.sse) best = { sse, level, trend };
  }
  return Array.from({ length: h }, (_, k) => best.level + (k + 1) * best.trend);
}

/** Sum of the four calendar quarters whose midpoints fall in NVIDIA fiscal year `fy` (Feb of fy−1 to Jan of fy). */
export function fiscalYearSum(quarters: readonly { quarter: QuarterKey; revenue: number }[], fy: number): number {
  const inFy = (q: QuarterKey) => q.startsWith(String(fy - 1)); // midpoints Feb 15, May 15, Aug 15, Nov 15 of fy−1
  return quarters.filter(x => inFy(x.quarter)).reduce((t, x) => t + x.revenue, 0);
}

const mape = (rows: BacktestRow[], k: 'model' | 'naive' | 'drift' | 'ets') =>
  rows.length ? rows.reduce((t, r) => t + Math.abs(r[k] - r.actual) / Math.abs(r.actual), 0) / rows.length * 100 : NaN;

/** `theories`: rules (default) or games mode with its theory switches (phase 4). */
export function rollingBacktest(build: BuildData, params: EngineParams, origins: QuarterKey[] = DEFAULT_ORIGINS, theories?: Theories): BacktestReport {
  const rows: BacktestRow[] = [];
  const turningPoints: BacktestRow[] = [];
  const flaggedOrigins: BacktestReport['flaggedOrigins'] = [];
  for (const o of backtestPaths(build, params, origins, theories)) {
    if (o.flagged.length) flaggedOrigins.push({ origin: o.origin, conditions: o.flagged });
    for (const target of BACKTEST_TARGETS) {
      const t = o.targets[target];
      if (!t) continue;
      const { hist } = t;
      const last = hist[hist.length - 1];
      const back = hist.slice(-5);
      const step = back.length > 1 ? (back[back.length - 1] - back[0]) / (back.length - 1) : 0;
      const etsPath = ets(hist, HORIZONS);
      const originTrend = Math.sign(step);
      let prevActual = last;
      for (const st of t.steps) {
        const a = st.actual;
        if (a === null || a === 0) { prevActual = a ?? prevActual; continue; }
        const h = st.horizon;
        const row: BacktestRow = { origin: o.origin, horizon: h, target, quarter: st.quarter, actual: a,
          model: st.model, naive: last, drift: last + h * step, ets: etsPath[h - 1] };
        rows.push(row);
        if (originTrend !== 0 && Math.sign(a - prevActual) === -originTrend) turningPoints.push(row);
        prevActual = a;
      }
    }
  }

  const summary = Object.fromEntries(BACKTEST_TARGETS.map(t => {
    const rs = rows.filter(r => r.target === t);
    const m = { modelMape: mape(rs, 'model'), naiveMape: mape(rs, 'naive'), driftMape: mape(rs, 'drift'), etsMape: mape(rs, 'ets') };
    return [t, { ...m, beatsAllBenchmarks: rs.length > 0 && m.modelMape < Math.min(m.naiveMape, m.driftMape, m.etsMape), n: rs.length }];
  })) as Record<BacktestTarget, TargetSummary>;

  return { rows, summary, turningPoints, flaggedOrigins, standard: 'point-only (ranges scored in phase 6)' };
}

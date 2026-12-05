// Rolling conditional backtest (spec §12): the report's shape. The engine's forecasts come from backtest-paths.ts;
// benchmarks, scores, calibration and the gate are computed in Python (python/aidm/backtest, python/aidm/calibrate;
// Step P), which writes data/build/backtest.json in this shape.
import type { QuarterKey } from '../data/schema';
import type { BacktestTarget } from './backtest-paths';

export { asOfFor, BACKTEST_TARGETS, latestBuildDate, type BacktestTarget } from './backtest-paths';

export interface BacktestRow {
  origin: QuarterKey; horizon: number; target: BacktestTarget; quarter: QuarterKey;
  actual: number; model: number; naive: number; drift: number;
  /** Holt's exponential smoothing, grid-searched. */
  ets: number;
  /** Damped-trend exponential smoothing and ARIMA (statsmodels; Step P upgrade 1). */
  etsDamped: number; arima: number;
}
export interface TargetSummary {
  modelMape: number; naiveMape: number; driftMape: number; etsMape: number; etsDampedMape: number; arimaMape: number;
  beatsAllBenchmarks: boolean; n: number;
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

/** Sum of the four calendar quarters whose midpoints fall in NVIDIA fiscal year `fy` (Feb of fy−1 to Jan of fy). */
export function fiscalYearSum(quarters: readonly { quarter: QuarterKey; revenue: number }[], fy: number): number {
  const inFy = (q: QuarterKey) => q.startsWith(String(fy - 1)); // midpoints Feb 15, May 15, Aug 15, Nov 15 of fy−1
  return quarters.filter(x => inFy(x.quarter)).reduce((t, x) => t + x.revenue, 0);
}

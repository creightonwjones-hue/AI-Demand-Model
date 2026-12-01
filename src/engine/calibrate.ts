// First calibration (spec §12): exhaustive grid search over a few listed params, fitted on backtest origins
// 2023Q1–2025Q2 with target quarters in 2023–2025, and scored separately on the held-out 2026 quarters.
import type { QuarterKey } from '../data/schema';
import type { BuildData } from './asof';
import { rollingBacktest, type BacktestRow, type BacktestTarget } from './backtest';
import { param } from './params';
import type { EngineParams, Theories } from './types';

export const FIT_ORIGINS: QuarterKey[] = ['2023Q1', '2023Q2', '2023Q3', '2023Q4', '2024Q1', '2024Q2', '2024Q3', '2024Q4', '2025Q1', '2025Q2'];
export const ALL_ORIGINS: QuarterKey[] = [...FIT_ORIGINS, '2025Q3', '2025Q4', '2026Q1', '2026Q2'];
/** Targets the objective averages; Anthropic has no quarterly actuals yet. */
const SCORED: BacktestTarget[] = ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex'];

export interface CalibrationResult { best: EngineParams; fitMape: number; holdoutMape: number; tried: number }

/** Mean over scored targets of each target's MAPE (percent); NaN when no row qualifies. */
export function objective(rows: readonly BacktestRow[]): number {
  const per = SCORED.map(t => rows.filter(r => r.target === t))
    .filter(rs => rs.length)
    .map(rs => rs.reduce((s, r) => s + Math.abs(r.model - r.actual) / Math.abs(r.actual), 0) / rs.length * 100);
  return per.length ? per.reduce((a, b) => a + b, 0) / per.length : NaN;
}

export const fitRows = (rows: readonly BacktestRow[]) => rows.filter(r => FIT_ORIGINS.includes(r.origin) && r.quarter <= '2025Q4');
export const holdoutRows = (rows: readonly BacktestRow[]) => rows.filter(r => r.quarter >= '2026Q1');
/** Phase 4 three-way split: decision parameters are fitted on target quarters up to 2025Q2, theories are chosen on the
 *  2025Q3–Q4 validation slice, and 2026 is kept for the backtest gate only. */
export const decisionFitRows = (rows: readonly BacktestRow[]) => rows.filter(r => FIT_ORIGINS.includes(r.origin) && r.quarter <= '2025Q2');
export const validationRows = (rows: readonly BacktestRow[]) => rows.filter(r => r.quarter >= '2025Q3' && r.quarter <= '2025Q4');

function withValues(p: EngineParams, values: Record<string, number>): EngineParams {
  const out = { ...p };
  for (const [k, v] of Object.entries(values)) out[k] = { ...p[k], value: v };
  return out;
}

export function calibrate(build: BuildData, params: EngineParams, keys: string[], grid: Record<string, number[]>): CalibrationResult {
  for (const k of keys) param(params, k); // throws on an unknown key
  const allowed = keys.map(k => (grid[k] ?? []).filter(v => (params[k].min === undefined || v >= params[k].min!) && (params[k].max === undefined || v <= params[k].max!)));
  // Every combination of allowed values; a key with no allowed value keeps its current value.
  let combos: Record<string, number>[] = [{}];
  keys.forEach((k, i) => {
    const vals = allowed[i].length ? allowed[i] : [params[k].value];
    combos = combos.flatMap(c => vals.map(v => ({ ...c, [k]: v })));
  });

  let best = { p: params, fit: Infinity, holdout: NaN };
  for (const c of combos) {
    const p = withValues(params, c);
    const rows = rollingBacktest(build, p, ALL_ORIGINS).rows;
    const fit = objective(fitRows(rows));
    if (fit < best.fit) best = { p, fit, holdout: objective(holdoutRows(rows)) };
  }
  return { best: best.p, fitMape: best.fit, holdoutMape: best.holdout, tried: combos.length };
}

/** Multipliers of a parameter's current value tried by the decision calibration (clipped to its min/max). */
const FACTORS: Record<number, number[]> = { 3: [0.5, 1, 2], 5: [0.5, 0.75, 1, 1.5, 2] };

/**
 * Phase 4 decision calibration: coordinate search — one parameter at a time over a `points`-point grid around its
 * current value inside its min/max (an even grid over the bounds when the value is 0), keeping the best fit error,
 * for `sweeps` passes. Games-mode rolling backtest; fit on the 2023–2025 rows, held-out error on 2026.
 */
export function calibrateDecisions(build: BuildData, params: EngineParams, keys: string[], theories: Theories,
  opts: { points: number; sweeps: number; origins?: QuarterKey[] }): CalibrationResult {
  for (const k of keys) param(params, k);
  const origins = opts.origins ?? ALL_ORIGINS;
  const score = (p: EngineParams) => rollingBacktest(build, p, origins, theories).rows;
  let best = params, bestFit = objective(decisionFitRows(score(params))), tried = 0;
  for (let sweep = 0; sweep < opts.sweeps; sweep++) {
    for (const k of keys) {
      const { value, min, max } = best[k];
      const lo = min ?? -Infinity, hi = max ?? Infinity;
      const raw = value !== 0 ? (FACTORS[opts.points] ?? FACTORS[5]).map(f => value * f)
        : Array.from({ length: opts.points }, (_, i) => (Number.isFinite(lo) && Number.isFinite(hi) ? lo + ((hi - lo) * i) / Math.max(1, opts.points - 1) : i));
      for (const v of raw.map(x => Math.min(hi, Math.max(lo, x)))) {
        tried++;
        const p = withValues(best, { [k]: v });
        const fit = objective(decisionFitRows(score(p)));
        if (fit < bestFit) { best = p; bestFit = fit; }
      }
    }
  }
  return { best, fitMape: bestFit, holdoutMape: objective(holdoutRows(score(best))), tried };
}

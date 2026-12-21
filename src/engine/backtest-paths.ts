// The engine's side of the rolling backtest (Step P): from each origin quarter the engine starts with only what was
// public 45 days after the quarter ended, while conditions and deals follow what actually happened later. This returns,
// per origin and target, the origin-known history and the model's forecasts next to the latest-known actuals. Benchmarks
// and scores are computed from it (python/aidm/backtest; until Step P Task 5 also src/engine/backtest.ts).
import { addQuarters } from '../data/quarters';
import type { QuarterKey } from '../data/schema';
import { asOfView, type AsOfData, type BuildData } from './asof';
import { buildConditions } from './conditions';
import { makeGrid } from './grid';
import { CASH_FUNDED } from './layers/clouds';
import { param } from './params';
import { runOnePath } from './run';
import type { EngineParams, RunResult, Theories } from './types';

export type BacktestTarget = 'nvidiaRevenue' | 'nvidiaDataCenter' | 'hyperscalerCapex' /* sum of the four cash-funded clouds */
  | 'anthropicRevenue';
export const BACKTEST_TARGETS: readonly BacktestTarget[] = ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex', 'anthropicRevenue'];
export const HORIZONS = 8;
const FILING_LAG_DAYS = 45;
export const DEFAULT_ORIGINS = (() => { const out: QuarterKey[] = []; for (let q: QuarterKey = '2023Q1'; q <= '2026Q2'; q = addQuarters(q, 1)) out.push(q); return out; })();

/** One forecast step: `actual` is null when the quarter is not reported (0 stays 0, as the turning-point rule tells them apart). */
export interface PathStep { horizon: number; quarter: QuarterKey; actual: number | null; model: number }
export interface OriginPaths {
  origin: QuarterKey;
  /** Last quarter scored for this origin (origin + 8, or the grid end). */
  end: QuarterKey;
  /** Conditions whose real history starts after the origin (their early path is a backfill). */
  flagged: string[];
  /** Targets with origin-known history; `hist` is the unbroken run of reported quarters ending at the last one known. */
  targets: Partial<Record<BacktestTarget, { hist: number[]; steps: PathStep[] }>>;
}

/** The day an origin quarter's filings were public: the quarter's last day plus 45 days. */
export function asOfFor(origin: QuarterKey): string {
  const y = Number(origin.slice(0, 4));
  const end = { 1: [y, 2, 31], 2: [y, 5, 30], 3: [y, 8, 30], 4: [y, 11, 31] }[Number(origin[5]) as 1 | 2 | 3 | 4];
  const d = new Date(Date.UTC(end[0], end[1], end[2] + FILING_LAG_DAYS));
  return d.toISOString().slice(0, 10);
}

/** Latest date anything in the build became public. */
export function latestBuildDate(b: BuildData): string {
  let d = '0000-00-00';
  for (const f of b.facts) if (f.asKnownAt > d) d = f.asKnownAt;
  for (const s of b.series) for (const p of s.points) if (p.asKnownAt > d) d = p.asKnownAt;
  return d;
}

/** A target's actual value from a data view, or undefined when not reported. */
function actual(d: AsOfData, t: BacktestTarget, q: QuarterKey): number | undefined {
  switch (t) {
    case 'nvidiaRevenue': return d.fact('nvidia', 'revenue', q)?.value;
    case 'nvidiaDataCenter': return d.fact('nvidia', 'segmentRevenue', q, 'Data Center')?.value;
    case 'anthropicRevenue': return d.fact('anthropic', 'revenue', q)?.value;
    case 'hyperscalerCapex': {
      let t = 0;
      for (const c of CASH_FUNDED) { const v = d.fact(c, 'capex', q)?.value; if (v === undefined) return undefined; t += v; }
      return t;
    }
  }
}

/** The model's value for a target. Hyperscaler capex: modelled AI capex grossed up to total by hyperscalerAiCapexShare. */
export function modelled(r: RunResult, t: BacktestTarget, i: number, p: EngineParams): number {
  switch (t) {
    case 'nvidiaRevenue': return r.nvidia[i].revenue;
    case 'nvidiaDataCenter': return r.nvidia[i].dataCenter;
    case 'anthropicRevenue': return r.entities.anthropic?.[i]?.revenue ?? 0;
    case 'hyperscalerCapex': return CASH_FUNDED.reduce((s, c) => s + (r.entities[c]?.[i]?.capex ?? 0), 0) / param(p, 'hyperscalerAiCapexShare');
  }
}

/** `theories`: rules (default) or games mode with its theory switches. */
export function backtestPaths(build: BuildData, params: EngineParams, origins: QuarterKey[] = DEFAULT_ORIGINS, theories?: Theories): OriginPaths[] {
  const grid = makeGrid();
  const latest = latestBuildDate(build);
  const truth = asOfView(build, latest);
  const conditions = buildConditions(truth, grid, latest);
  const out: OriginPaths[] = [];
  for (const origin of origins) {
    const asOf = asOfFor(origin);
    const known = asOfView(build, asOf);
    const flagged = Object.values(conditions).filter(c => c.firstHistory && c.firstHistory > origin).map(c => c.id);
    const start = addQuarters(origin, 1);
    const lastQ = grid.quarters[grid.quarters.length - 1];
    const end = [addQuarters(origin, HORIZONS), lastQ].sort()[0];
    const run = runOnePath({ build, params, conditions, asOf, start, end, dealsKnownUntil: latest, ...(theories ? { theories } : {}) });
    const targets: OriginPaths['targets'] = {};
    for (const target of BACKTEST_TARGETS) {
      // A firm that files later than 45 days, like NVIDIA, may not have reported the origin quarter itself yet.
      const hist: number[] = [];
      let q = origin;
      while (q >= grid.quarters[0] && actual(known, target, q) === undefined && q > addQuarters(origin, -2)) q = addQuarters(q, -1);
      for (; q >= grid.quarters[0]; q = addQuarters(q, -1)) {
        const v = actual(known, target, q);
        if (v === undefined) break;
        hist.unshift(v);
      }
      if (hist.length === 0) continue;
      const steps: PathStep[] = [];
      for (let h = 1; h <= HORIZONS; h++) {
        const quarter = addQuarters(origin, h);
        if (quarter > end) break;
        steps.push({ horizon: h, quarter, actual: actual(truth, target, quarter) ?? null, model: modelled(run, target, grid.idx(quarter), params) });
      }
      targets[target] = { hist, steps };
    }
    out.push({ origin, end, flagged, targets });
  }
  return out;
}

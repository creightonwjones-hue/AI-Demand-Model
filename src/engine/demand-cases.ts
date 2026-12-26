// Three cases for how fast AI demand growth fades (owner decision 2026-12-26). The forecast's later years depend on this one
// assumption, so it is shown as cases, not one line. 'slow' is the model's own settings: the forecast as it was.
// Settings and their basis: config/demand-cases.json. No probabilities: none of the tests support any.
import casesJson from '../../config/demand-cases.json';
import type { QuarterKey } from '../data/schema';
import type { DemandCaseResult, EngineParams, RunResult } from './types';

export type DemandCaseId = 'slow' | 'medium' | 'fast';
export interface DemandCase { id: DemandCaseId; name: string; params: Record<string, number>; note: string; basis: string }

export const DEMAND_CASES = casesJson.cases as unknown as readonly DemandCase[];
export const DEFAULT_CASE: DemandCaseId = 'slow';
export const isDemandCase = (x: unknown): x is DemandCaseId => DEMAND_CASES.some(c => c.id === x);

/** The model's settings with a case's own put in; a setting outside its allowed range is refused. */
export function caseParams(p: EngineParams, id: DemandCaseId): EngineParams {
  const c = DEMAND_CASES.find(x => x.id === id)!;
  const out = { ...p } as EngineParams;
  for (const [key, value] of Object.entries(c.params)) {
    if (!p[key]) throw new Error(`demand case ${id}: unknown setting ${key}`);
    const { min = -Infinity, max = Infinity } = p[key];
    if (value < min || value > max) throw new Error(`demand case ${id}: ${key} ${value} is outside ${min} to ${max}`);
    out[key] = { ...p[key], value };
  }
  return out;
}

/** What the page shows of a case: NVIDIA revenue by fiscal year (calendar year + 1), AI demand at the end, and who fails. */
export function caseResult(id: DemandCaseId, run: RunResult, aiSpendAtEnd: number): DemandCaseResult {
  const years = [...new Set(run.grid.quarters.filter(q => q >= run.start).map(q => q.slice(0, 4)))];
  return { id, aiSpendAtEnd,
    nvidiaFy: years.map(y => ({ fy: Number(y) + 1, usd: run.nvidia.filter(n => n.quarter.startsWith(y)).reduce((t, n) => t + n.revenue, 0) })),
    defaults: run.events.filter(e => e.kind === 'default').map(e => ({ entityId: e.entityId, quarter: e.quarter as QuarterKey })) };
}

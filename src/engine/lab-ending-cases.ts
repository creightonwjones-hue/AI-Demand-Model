// "What if an AI lab fails?" for the page (owner decision 2026-12-27): each lab with sales, each ending, and how much of the lost
// spending never comes back. What-ifs, not forecasts: no odds, and the failure quarter is chosen, not predicted.
import { LAB_ENDINGS } from './lab-endings';
import { runOnePath, type EngineInput } from './run';
import type { EngineParams, LabEndingResult, RunResult } from './types';

export const FAILURE_QUARTER = '2027Q3';
export const LOST_SHARES = { low: 0.1, high: 0.5 };

export const nvidiaByFy = (r: RunResult) => {
  const years = [...new Set(r.grid.quarters.filter(q => q >= r.start).map(q => q.slice(0, 4)))];
  return years.map(y => ({ fy: Number(y) + 1, usd: r.nvidia.filter(n => n.quarter.startsWith(y)).reduce((t, n) => t + n.revenue, 0) }));
};
const withLost = (p: EngineParams, value: number): EngineParams => ({ ...p, labFailureLostShare: { ...p.labFailureLostShare, value } });

export function labEndingCases(input: EngineInput): LabEndingResult[] {
  return ['anthropic', 'openai'].flatMap(lab => LAB_ENDINGS.map(ending => {
    const run = (params: EngineParams) => {
      const r = runOnePath({ ...input, params, scenario: { labFailure: { lab, quarter: FAILURE_QUARTER, ending } } });
      if (r.invariantErrors.length) throw new Error(`${lab} ${ending}: ${r.invariantErrors[0]}`);
      return nvidiaByFy(r);
    };
    return { lab, ending, quarter: FAILURE_QUARTER, nvidiaFy: run(input.params),
      lastFyIfLost: { low: run(withLost(input.params, LOST_SHARES.low)).at(-1)!.usd, high: run(withLost(input.params, LOST_SHARES.high)).at(-1)!.usd } };
  }));
}

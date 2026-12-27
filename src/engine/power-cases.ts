// How much the forecast rests on how fast data centres get built (owner decision 2026-12-27): each demand case under the lowest and the highest
// published forecast, the middle path the model runs on, and no power limit at all. What-ifs without odds.
import { asOfView } from './asof';
import { buildConditions } from './conditions';
import { caseParams, DEMAND_CASES } from './demand-cases';
import { makeGrid } from './grid';
import { nvidiaByFy } from './lab-ending-cases';
import { runOnePath, type EngineInput } from './run';
import type { PowerCaseResult } from './types';

/** GW added each quarter in the case without a limit: far more than any demand case can use. */
const PLENTY = 200;

export function powerCases(input: EngineInput): PowerCaseResult[] {
  return DEMAND_CASES.map(d => {
    const p = caseParams(input.params, d.id), base = buildConditions(asOfView(input.build, input.asOf), makeGrid(), input.asOf, { params: p });
    const b = base.powerGw.buildForecast;
    if (!b) throw new Error(`power cases: no build forecast was public at ${input.asOf}`);
    const run = (values: number[]) => {
      const r = runOnePath({ ...input, params: p, conditions: { ...base, powerGw: { ...base.powerGw, values } } });
      if (r.invariantErrors.length) throw new Error(`power case ${d.id}: ${r.invariantErrors[0]}`);
      return nvidiaByFy(r).map(y => y.usd);
    };
    return { demand: d.id, low: run(b.low), main: run(base.powerGw.values), high: run(b.high), none: run(base.powerGw.values.map((v, i) => v + i * PLENTY)) };
  });
}

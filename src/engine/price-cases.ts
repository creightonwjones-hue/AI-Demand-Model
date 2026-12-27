// How much the forecast rests on NVIDIA keeping its prices (owner decision 2026-12-27): each demand case with the price rule off, as
// used, and at the top of the range seen in past slumps. What-ifs without odds.
import { buildConditions } from './conditions';
import { asOfView } from './asof';
import { caseParams, DEMAND_CASES } from './demand-cases';
import { makeGrid } from './grid';
import { nvidiaByFy } from './lab-ending-cases';
import { runOnePath, type EngineInput } from './run';
import type { PriceCaseResult } from './types';

/** Micron 2019, the steepest of the slumps measured (config priceFallPerSalesFall). */
export const STEEP_FALL = 0.8;

export function priceCases(input: EngineInput): PriceCaseResult[] {
  const th = input.theories!;
  const off = { ...th, theories: { ...th.theories, priceCycle: { ...th.theories.priceCycle, enabled: false } } };
  return DEMAND_CASES.map(c => {
    const p = caseParams(input.params, c.id), conditions = buildConditions(asOfView(input.build, input.asOf), makeGrid(), input.asOf, { params: p });
    const run = (x: Partial<EngineInput>) => {
      const r = runOnePath({ ...input, params: p, conditions, ...x });
      if (r.invariantErrors.length) throw new Error(`price case ${c.id}: ${r.invariantErrors[0]}`);
      const ahead = r.nvidia.filter(q => q.quarter >= r.start);
      return { lastFyUsd: nvidiaByFy(r).at(-1)!.usd, lowestMargin: Math.min(...ahead.map(q => q.grossMargin)) };
    };
    return { demand: c.id, fixed: run({ theories: off }), used: run({}),
      steep: run({ params: { ...p, priceFallPerSalesFall: { ...p.priceFallPerSalesFall, value: STEEP_FALL } } }) };
  });
}

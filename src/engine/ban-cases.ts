// How much the forecast rests on local bans and cancellations (owner decision 2026-12-27): each demand case with no opposition, as it stands
// now, spreading, and under a national pause. What-ifs without odds.
import { asOfView } from './asof';
import { buildConditions } from './conditions';
import { caseParams, DEMAND_CASES } from './demand-cases';
import { makeGrid } from './grid';
import { nvidiaByFy } from './lab-ending-cases';
import { runOnePath, type EngineInput } from './run';
import type { BanCaseResult } from './types';

/** Bans reach three times today's share of the US pipeline. In the year to October 2026 the places with a planned project and a ban went from 14 to 85. */
export const SPREAD = 3;
export const NATIONAL_PAUSE = { from: '2027Q3', quarters: 8 } as const;

export function banCases(input: EngineInput): BanCaseResult[] {
  const th = input.theories!;
  const off = { ...th, theories: { ...th.theories, localBans: { ...th.theories.localBans, enabled: false } } };
  return DEMAND_CASES.map(d => {
    const p = caseParams(input.params, d.id), conditions = buildConditions(asOfView(input.build, input.asOf), makeGrid(), input.asOf, { params: p });
    const run = (x: Partial<EngineInput>) => {
      const r = runOnePath({ ...input, params: p, conditions, ...x });
      if (r.invariantErrors.length) throw new Error(`ban case ${d.id}: ${r.invariantErrors[0]}`);
      return { totalUsd: nvidiaByFy(r).reduce((t, y) => t + y.usd, 0), mostHeldGw: Math.max(0, ...(r.politics ?? []).map(x => x.heldGw ?? 0)) };
    };
    return { demand: d.id, none: run({ theories: off }), now: run({}),
      spread: run({ params: { ...p, moratoriaSpread: { ...p.moratoriaSpread, value: SPREAD } } }), pause: run({ scenario: { nationalPause: NATIONAL_PAUSE } }) };
  });
}

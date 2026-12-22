// Demand anchor (owner decision 2026-12-22): how much AI capacity the hyperscalers' customers justify building. Before
// this, a firm's "need" was its own last spending grown forward, so any past spending justified itself and a collapse in
// demand changed nothing. Games mode with theory `demandAnchor` only.
//
// Accelerator principle (Clark 1917; Jorgenson 1963): the capacity to buy each quarter is what growth adds plus what
// wears out, i.e. demand level × (growth + 1/life). The level is all compute wanted this quarter (labs and self-hosted
// open models); no company publishes demand for its own AI products, so that is assumed to move with it.
import type { EngineState } from './init';
import { theoryOn } from './decisions';
import { param } from './params';
import type { Conditions, EngineParams } from './types';

export const anchorOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'demandAnchor') === 1;

/** Demand is measured from the first quarter with reported AI-lab revenue (2025Q1). Before that the condition only holds
 *  that first value flat, a placeholder that must not justify or forbid any spending. */
export const demandMeasured = (s: EngineState, c: Conditions): boolean =>
  c.aiSpend.firstHistory !== undefined && s.grid.quarters[s.q] >= c.aiSpend.firstHistory;

/** Records this quarter's total compute need. Expected growth starts at the first growth seen, then adjusts like every
 *  other expectation (expectationGain). The first quarter with a growth rate is the base every later quarter compares to. */
export function noteDemand(s: EngineState, c: Conditions, needUsd: number, p: EngineParams): void {
  if (!demandMeasured(s, c)) return;
  const m = s.memory, last = m['pull:level'];
  m['pull:level'] = needUsd;
  if (last === undefined || !(last > 0)) return;
  const seen = needUsd / last - 1;
  m['pull:growth'] = m['pull:growth'] === undefined ? seen : m['pull:growth'] + param(p, 'expectationGain') * (seen - m['pull:growth']);
  const pull = needUsd * Math.max(0, m['pull:growth'] + 1 / param(p, 'gpuEconomicLifeQuarters'));
  if (m['pull:base'] === undefined) m['pull:base'] = pull;
  m['pull:index'] = m['pull:base'] > 0 ? pull / m['pull:base'] : NaN;
}

/** AI capex that customers' demand justifies for a firm this quarter: what it spent in the base quarter (taken as
 *  justified by demand then) times the demand index. undefined when demand has not been measured. */
export function justifiedCapex(s: EngineState, id: string, lastCapex: number): number | undefined {
  const m = s.memory;
  if (!anchorOn(s) || !Number.isFinite(m['pull:index'])) return undefined;
  m[`pull:capex0:${id}`] ??= lastCapex;
  return m[`pull:capex0:${id}`] * m['pull:index'];
}

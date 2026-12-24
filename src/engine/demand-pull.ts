// Demand anchor (owner decision 2026-12-22): how much AI capacity the hyperscalers' customers justify building. Before
// this, a firm's "need" was its own last spending grown forward, so any past spending justified itself and a collapse in
// demand changed nothing. Games mode with theory `demandAnchor` only.
//
// Accelerator principle (Clark 1917; Jorgenson 1963): the capacity to buy each quarter is what growth adds plus what
// wears out, i.e. demand level × (growth + 1/life). The level is all compute wanted this quarter (labs and self-hosted
// open models); no company publishes demand for its own AI products, so that is assumed to move with it.
//
// Theory `overbuildMemory` (2026-12-24): the rule above assumes capacity always equals demand, so it forgets what was already
// overbuilt. With the memory on, capacity is a stock: spending adds to it and 1/life of it wears out. Firms buy what growth
// and wear call for, plus or minus the gap between demand and capacity, closed over the time a data centre takes to build
// (stock adjustment: Chenery 1952; Sterman 1989). A shortage raises buying the same way. In the base quarter capacity is
// taken to match demand. Assumes money spent becomes capacity at once.
import type { EngineState } from './init';
import { theoryOn } from './decisions';
import { param } from './params';
import type { Conditions, EngineParams } from './types';

const SPENT = 'aicapex:';
const memoryOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'overbuildMemory') === 1;
/** All clouds' AI spending last quarter: they serve the same customers, so they share one stock of capacity. */
const lastSpending = (s: EngineState): number => Object.keys(s.memory).reduce((t, k) => (k.startsWith(SPENT) ? t + s.memory[k] : t), 0);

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
  const wear = 1 / param(p, 'gpuEconomicLifeQuarters');
  let pull = needUsd * Math.max(0, m['pull:growth'] + wear);
  if (m['pull:base'] === undefined) {
    m['pull:base'] = pull;
    m['pull:stock'] = needUsd;
  } else if (memoryOn(s) && lastSpending(s) > 0) {
    // The base quarter's spending bought `pull:base` of capacity; every later dollar buys in proportion.
    m['pull:spent0'] ??= lastSpending(s);
    m['pull:stock'] = m['pull:stock'] * (1 - wear) + m['pull:base'] * lastSpending(s) / m['pull:spent0'];
    pull = Math.max(0, needUsd * (m['pull:growth'] + wear) + (needUsd - m['pull:stock']) / param(p, 'buildingLeadQuarters'));
  }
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

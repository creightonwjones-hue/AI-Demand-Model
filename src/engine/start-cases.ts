// How far the forecast moves if the AI-lab sales starting point is off (owner decision 2026-12-26, "fix the start").
// OpenAI publishes no revenue, so the start rests on press reports. Two alternatives, both from sourced series:
//   low  - this quarter grows only as far as the latest reported run-rates of the two labs, and growth fades from there;
//   high - OpenAI's sales counted the way Anthropic counts its own (sales through cloud partners in full).
// Checks only: neither replaces the start in the forecast, and neither carries odds.
import type { AsOfData } from './asof';
import { param } from './params';
import type { ConditionPath, Conditions, EngineParams, Grid } from './types';

export type StartCaseId = 'low' | 'high';
const RUN_RATE = { openai: 'openai-run-rate-reported', anthropic: 'anthropic-run-rate-reported' };
const OPENAI_GROSS = 'openai-arr-axios';
const OPENAI_QUARTERLY = 'openai-revenue-quarterly-reported';
const QUARTERS_PER_YEAR = 4;

/** Conditions with AI-lab spending from another start; undefined where a figure it needs is not known yet. */
export function startConditions(cond: Conditions, id: StartCaseId, view: AsOfData, params: EngineParams, grid: Grid): Conditions | undefined {
  const a = cond.aiSpend, last = a.origin.lastIndexOf('history');
  const latest = (series: string) => view.series(series).at(-1)?.value;
  const net = latest(RUN_RATE.openai);
  if (last < 0 || last + 1 >= a.values.length || net === undefined) return undefined;
  const values = [...a.values];
  if (id === 'high') {
    const gross = latest(OPENAI_GROSS), openai = latest(OPENAI_QUARTERLY);
    if (gross === undefined || openai === undefined) return undefined;
    const level = 1 + (openai * QUARTERS_PER_YEAR * (gross / net - 1)) / values[last];
    for (let i = last; i < values.length; i++) values[i] *= level;
  } else {
    const anthropic = latest(RUN_RATE.anthropic);
    if (anthropic === undefined) return undefined;
    // The run-rates cover Anthropic and OpenAI; the estimated labs are taken to grow at the same rate.
    const quarter = grid.quarters[last], openai = view.series(OPENAI_QUARTERLY).at(-1)?.value, ant = view.fact('anthropic', 'revenue', quarter)?.value;
    if (openai === undefined || ant === undefined) return undefined;
    const now = values[last] * (net + anthropic) / ((openai + ant) * QUARTERS_PER_YEAR), longRun = Math.log(1 + param(params, 'aiSpendLongRunQuarterlyGrowth'));
    const decay = 0.5 ** (1 / param(params, 'aiSpendGrowthHalfLifeQuarters'));
    let growth = Math.log(now / values[last]);
    values[last + 1] = now;
    for (let i = last + 2; i < values.length; i++) { growth = longRun + (growth - longRun) * decay; values[i] = values[i - 1] * Math.exp(growth); }
  }
  const scaled = (xs: readonly number[]) => xs.map((x, i) => x * values[i] / a.values[i]);
  const path: ConditionPath = { ...a, values, low: scaled(a.low), high: scaled(a.high),
    notes: `${a.notes ?? ''} Starting point changed for a check (${id}, from ${grid.quarters[last]}).` };
  return { ...cond, aiSpend: path };
}

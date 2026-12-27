// Checks on the two softest inputs behind the AI labs (owner decision 2026-12-27, "add missing players"): how large Gemini's unpublished
// sales are, and whether the leading lab keeps taking share. What-ifs: neither replaces the forecast, and neither carries odds.
import type { BuildData } from './asof';
import { nvidiaByFy } from './lab-ending-cases';
import { runOnePath, type EngineInput } from './run';
import type { LabShareResult } from './types';

const GEMINI = 'gemini-revenue-quarterly-estimate';
/** Gemini sales in 2026Q3 from market shares instead of token counts: Google's 9% of business AI spending (Menlo Ventures 2026, an
 *  Anthropic investor) against OpenAI's 31% of 40% of its sales (low) and against Anthropic's 55% of all its sales (high). */
export const GEMINI_RANGE = { low: 1.2e9, high: 2.8e9 };
/** The rule used until 2026-12-27: the leader takes 10% of every rival's sales each quarter. */
export const LEADER_DRIFT = 0.1;

export function withGemini(build: BuildData, quarterUsd: number): BuildData {
  const latest = build.series.find(s => s.id === GEMINI)?.points.at(-1)?.value;
  if (!latest) throw new Error(`missing series ${GEMINI}`);
  return { ...build, series: build.series.map(s => (s.id !== GEMINI ? s : { ...s, points: s.points.map(p => ({ ...p, value: p.value * quarterUsd / latest })) })) };
}

export function labShareCases(input: EngineInput): LabShareResult[] {
  const p = input.params;
  const run = (id: LabShareResult['id'], x: Partial<EngineInput>): LabShareResult => {
    const r = runOnePath({ ...input, ...x });
    if (r.invariantErrors.length) throw new Error(`${id}: ${r.invariantErrors[0]}`);
    return { id, nvidiaFy: nvidiaByFy(r) };
  };
  return [
    run('leader-keeps-winning', { params: { ...p, labShareDrift: { ...p.labShareDrift, value: LEADER_DRIFT } } }),
    run('gemini-low', { build: withGemini(input.build, GEMINI_RANGE.low) }),
    run('gemini-high', { build: withGemini(input.build, GEMINI_RANGE.high) }),
  ];
}

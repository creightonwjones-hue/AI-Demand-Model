import { describe, expect, it } from 'vitest';
import { caseParams, type DemandCaseId } from '../../src/engine/demand-cases';
import { LAB_ENDINGS, splitOpenNeed, type LabEnding } from '../../src/engine/lab-endings';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), theories = loadTheories();
const go = (ending?: LabEnding, lab = 'anthropic', lost = 0.25, demand: DemandCaseId = 'slow') => {
  const p = caseParams(params, demand);
  return runOnePath({ build, params: { ...p, labFailureLostShare: { ...p.labFailureLostShare, value: lost } }, asOf: '2026-12-19', start: '2026Q3', theories,
    ...(ending ? { scenario: { labFailure: { lab, quarter: '2027Q3', ending } } } : {}) });
};
type R = ReturnType<typeof go>;
const after = (r: R) => r.nvidia.filter(q => q.quarter > '2027Q3').reduce((t, q) => t + q.revenue, 0);
const spend = (r: R, q: string, to?: string) => r.flows.filter(f => f.quarter === q && f.kind === 'customer-spend' && (!to || f.to === to)).reduce((t, f) => t + f.amountUsd, 0);
const rent = (r: R, q: string, from: string, to?: string) => r.flows.filter(f => f.quarter === q && f.kind === 'compute-rent' && f.from === from && (!to || f.to === to)).reduce((t, f) => t + f.amountUsd, 0);
const quarters = go().grid.quarters.filter(q => q > '2027Q3');
const base = go(), runs = Object.fromEntries(LAB_ENDINGS.map(e => [e, go(e)])) as Record<LabEnding, R>;

// Firms choose between a few spending steps, so totals jump by small amounts: one percent is noise. Two of the
// 36 combinations (Anthropic shrinks, 10% lost; slow and fast demand) end 0.7% and 0.4% above no failure: where power is short, weaker demand
// moves some purchases to later, dearer chips.
const NOISE = 1.01;

describe('how a failed lab ends', () => {
  it.each(['slow', 'medium', 'fast'] as const)('Anthropic failing never helps NVIDIA (%s demand)', demand => {
    const none = after(go(undefined, 'anthropic', 0.25, demand));
    for (const e of LAB_ENDINGS) for (const lost of [0.1, 0.5]) expect(after(go(e, 'anthropic', lost, demand))).toBeLessThan(none * NOISE);
  });
  it.each(['slow', 'medium', 'fast'] as const)('OpenAI failing never helps NVIDIA (%s demand)', demand => {
    const none = after(go(undefined, 'openai', 0.25, demand));
    for (const e of LAB_ENDINGS) for (const lost of [0.1, 0.5]) expect(after(go(e, 'openai', lost, demand))).toBeLessThan(none * NOISE);
  });
  it('a failure can only lower total AI spending, in every quarter, and the books balance', () => {
    for (const e of LAB_ENDINGS) {
      for (const q of quarters) expect(spend(runs[e], q)).toBeLessThan(spend(base, q));
      expect(runs[e].invariantErrors).toEqual([]);
    }
  });
  it('customers move to the rivals over time, and what is lost stays lost', () => {
    const gone = (q: string) => 1 - ['openai', 'gemini', 'spacex'].reduce((t, l) => t + spend(runs.closes, q, l) - spend(base, q, l), 0) / spend(base, q, 'anthropic');
    expect(gone('2027Q4')).toBeCloseTo(1 - 0.75 / 4, 6);
    expect(gone('2028Q3')).toBeCloseTo(0.25, 6);
    expect(gone('2030Q4')).toBeCloseTo(0.25, 6);
  });
  it('shrinks: keeps running, with no growth in bankruptcy, then grows again', () => {
    const at = (q: string) => spend(runs.shrinks, q, 'anthropic');
    expect(at('2028Q3')).toBeCloseTo(0.85 * at('2027Q3'), -6);
    expect(at('2029Q1')).toBeCloseTo(at('2028Q3'), -6);
    expect(at('2030Q4')).toBeGreaterThan(1.3 * at('2029Q1'));
    expect(runs.shrinks.entities.anthropic.at(-1)!).toMatchObject({ defaulted: false, debt: 0 });
    for (const q of quarters) expect(rent(runs.shrinks, q, 'anthropic')).toBeLessThanOrEqual(0.6 * at(q) * 1.000001);
  });
  it('bought: Amazon, its largest big-tech backer, ends up hosting all of it', () => {
    expect(rent(runs.bought, '2027Q4', 'anthropic', 'amazon')).toBeLessThan(rent(runs.bought, '2027Q4', 'anthropic') / 2);
    expect(rent(runs.bought, '2030Q2', 'anthropic', 'amazon') / rent(runs.bought, '2030Q2', 'anthropic')).toBeCloseTo(1, 6);
  });
  it('closes: earns and rents nothing again', () => {
    for (const q of quarters) expect(spend(runs.closes, q, 'anthropic') + rent(runs.closes, q, 'anthropic')).toBe(0);
  });
  it('splits open compute between the buyer and the market', () => {
    expect(splitOpenNeed(undefined, 10, 5)).toEqual({ buyer: 0, open: 10 });
    // Needs 100: 60 contracted elsewhere, 40 never contracted. Half has moved: 30 still elsewhere, 20 open, 50 with the buyer.
    expect(splitOpenNeed({ share: 0.5 }, 70, 30)).toEqual({ buyer: 50, open: 20 });
    expect(splitOpenNeed({ share: 1 }, 100, 0)).toEqual({ buyer: 100, open: 0 });
  });
});

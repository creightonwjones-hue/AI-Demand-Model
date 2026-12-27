// Demand anchor (owner decision 2026-12-22): hyperscaler spending is justified by customers' demand, not by its own past.
import { describe, expect, it } from 'vitest';
import { noteDemand, justifiedCapex } from '../../src/engine/demand-pull';
import type { EngineState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';
import type { Conditions, Theories } from '../../src/engine/types';

const build = loadBuild(), params = loadParams(), on = loadTheories();
const off: Theories = { ...on, theories: { ...on.theories, demandAnchor: { ...on.theories.demandAnchor, enabled: false } } };
const revenue2028 = (th: Theories, factor?: number, from = '2028Q1', to = '2028Q4') => runOnePath({ build, params, asOf: '2026-12-19', start: '2026Q3', theories: th,
  ...(factor ? { scenario: { demandScale: { from: '2027Q3', factor } } } : {}) })
  .nvidia.filter(x => x.quarter >= from && x.quarter <= to).reduce((t, x) => t + x.revenue, 0);

describe('demand anchor in the full model', () => {
  const base = revenue2028(on);
  it('a deep fall in AI demand cuts NVIDIA revenue by at least a quarter; without the anchor it barely moves', () => {
    expect(revenue2028(on, 0.25) / base).toBeLessThan(0.75);
    expect(revenue2028(off, 0.25) / revenue2028(off)).toBeGreaterThan(0.85);
  });
  it('the deeper the fall in demand, the lower the revenue, and a surge raises it', () => {
    const path = [0.25, 0.5, 0.75].map(f => revenue2028(on, f));
    expect(path[0]).toBeLessThan(path[1]);
    expect(path[1]).toBeLessThan(path[2]);
    expect(path[2]).toBeLessThan(base);
    // Over the whole forecast: where power is short, a surge uses it up sooner, which moves sales earlier and can leave one year lower.
    expect(revenue2028(on, 1.5, '2027Q3', '2030Q4')).toBeGreaterThan(revenue2028(on, undefined, '2027Q3', '2030Q4'));
  });
});

describe('justified capex', () => {
  const quarters = ['2024Q4', '2025Q1', '2025Q2', '2025Q3', '2025Q4'];
  const state = () => ({ q: 1, grid: { quarters }, memory: {}, theories: on }) as unknown as EngineState;
  const cond = (firstHistory?: string) => ({ aiSpend: { firstHistory } }) as unknown as Conditions;
  const feed = (s: EngineState, c: Conditions, needs: number[]) => needs.forEach((n, i) => { s.q = i + 1; noteDemand(s, c, n, params); });

  it('is the spending of the base quarter when demand is first measured, whatever the firm spends later', () => {
    const s = state();
    feed(s, cond('2025Q1'), [100, 120]);
    expect(justifiedCapex(s, 'microsoft', 50)).toBeCloseTo(50);
    expect(justifiedCapex(s, 'microsoft', 500)).toBeCloseTo(50);
  });
  it('falls when demand falls and when demand growth slows', () => {
    const run = (next: number) => { const s = state(); feed(s, cond('2025Q1'), [100, 120]); justifiedCapex(s, 'x', 50); s.q = 3; noteDemand(s, cond('2025Q1'), next, params); return justifiedCapex(s, 'x', 50)!; };
    expect(run(30)).toBeLessThan(50 * 0.3);
    expect(run(121)).toBeLessThan(50);
    expect(run(144)).toBeGreaterThan(50);
  });
  it('is not measured before AI-lab revenue was reported: a placeholder justifies nothing', () => {
    const s = state();
    feed(s, cond('2025Q4'), [100, 120]);
    expect(justifiedCapex(s, 'microsoft', 50)).toBeUndefined();
    const none = state();
    feed(none, cond(undefined), [100, 120]);
    expect(justifiedCapex(none, 'microsoft', 50)).toBeUndefined();
  });
});

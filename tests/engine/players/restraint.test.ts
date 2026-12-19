// Restraint Task 4 (design 2026-12-19 §5.3, §5.4): the warning signs and contestedness each hyperscaler sees.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { loadBuild, loadParams } from '../../../src/engine/node-io';
import { CAPEX_OPTIONS, HYPERSCALERS, hyperscalerContext } from '../../../src/engine/players/hyperscalers';
import { SIGNALS, contestedness, scaleCapexOcf, signalValues } from '../../../src/engine/players/restraint';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const fresh = () => initState(data, params, grid, '2026Q3');

describe('warning signs', () => {
  it('capex above the usual cash-flow ratio raises the signal, steeper past 100%', () => {
    expect(scaleCapexOcf(0.9, 0.6)).toBeCloseTo(0.25, 12);
    expect(scaleCapexOcf(1.2, 0.6)).toBeCloseTo(0.7, 12);
    expect(scaleCapexOcf(0.5, 0.6)).toBe(0);
    expect(scaleCapexOcf(3, 0.6)).toBe(1);
  });

  it('missing depreciation history gives 0 and lists the signal as unmeasured', () => {
    const s = fresh();
    delete s.memory['deprload:usual:meta'];
    const v = signalValues(s, cond, params, 'meta', s.memory['aicapex:meta'] ?? 1e10);
    expect(v.scaled.deprLoad).toBe(0);
    expect(v.unmeasured).toContain('deprLoad');
  });

  it('every signal stays in [0, 1] for every firm and option at the forecast start', () => {
    const s = fresh();
    for (const id of HYPERSCALERS) {
      const ctx = hyperscalerContext(s, cond, params, id);
      for (const g of CAPEX_OPTIONS) {
        const v = signalValues(s, cond, params, id, ctx.lastCapex * (1 + g));
        for (const k of SIGNALS) {
          expect(Number.isFinite(v.scaled[k]), `${id} ${g} ${k}`).toBe(true);
          expect(v.scaled[k]).toBeGreaterThanOrEqual(0);
          expect(v.scaled[k]).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('the usual cash-flow ratio and depreciation load come from the firms\' filings', () => {
    const s = fresh();
    for (const id of HYPERSCALERS) {
      expect(s.memory[`capexocf:usual:${id}`], id).toBeGreaterThan(0);
      expect(s.memory[`deprload:usual:${id}`], id).toBeGreaterThan(0);
    }
  });
});

describe('contestedness', () => {
  const withVintages = (costs: Record<string, [number, number]>) => {
    // [cost bought 4+ quarters ago, cost bought this quarter] per firm
    const s = fresh();
    const q = s.grid.quarters[s.q], q4 = s.grid.quarters[s.q - 4];
    for (const id of HYPERSCALERS) s.ledger.sheets[id].chipVintages = [
      { quarter: q4, units: 1, costUsd: costs[id]?.[0] ?? 0 }, { quarter: q, units: 1, costUsd: costs[id]?.[1] ?? 0 }];
    return s;
  };

  it('is 0 when shares are frozen, all compute is contracted and the firms are equal', () => {
    const s = withVintages(Object.fromEntries(HYPERSCALERS.map(id => [id, [10, 10]])));
    s.memory.uncontracted = 0;
    const c = contestedness(s, 'microsoft', HYPERSCALERS);
    expect(c.value).toBe(0);
    expect([c.swing, c.uncontracted, c.gap]).toEqual([0, 0, 0]);
  });

  it('rises with share swings, unsigned compute and distance from the leader', () => {
    const s = withVintages({ microsoft: [10, 0], alphabet: [10, 30], amazon: [10, 10], meta: [10, 10] });
    s.memory.uncontracted = 0.6;
    const c = contestedness(s, 'microsoft', HYPERSCALERS);
    expect(c.swing).toBeGreaterThan(0);
    expect(c.gap).toBeGreaterThan(0);
    expect(c.uncontracted).toBe(0.6);
    expect(c.value).toBeGreaterThan(0.3);
    expect(c.value).toBeLessThanOrEqual(1);
  });

  it('renormalises over the firms still in the game after one defaults', () => {
    const s = withVintages({ microsoft: [10, 10], alphabet: [10, 10], amazon: [10, 10], meta: [40, 40] });
    s.memory.uncontracted = 0.2;
    const three = HYPERSCALERS.filter(id => id !== 'meta');
    const c = contestedness(s, 'microsoft', three);
    expect(Number.isFinite(c.value)).toBe(true);
    expect(c.gap).toBe(0); // equal among the three left
  });
});

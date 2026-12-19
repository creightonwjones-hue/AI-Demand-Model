// Restraint Task 7 (design 2026-12-19 §5.5, §6): test-only scenarios. With every warning sign at bust level the
// hyperscalers must cut; after a demand surprise at least one must speed back up.
import { describe, expect, it } from 'vitest';
import { addQuarters } from '../../src/data/quarters';
import { latestBuildDate } from '../../src/engine/backtest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { HYPERSCALERS } from '../../src/engine/players/hyperscalers';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild();
const params = loadParams();
const asOf = latestBuildDate(build);
const grid = makeGrid();
const cond = buildConditions(asOfView(build, asOf), grid, asOf);
const theories = loadTheories();
const start = '2026Q3';
const totalCapex = (r: ReturnType<typeof runOnePath>, q: string) =>
  HYPERSCALERS.reduce((t, id) => t + (r.entities[id].find(e => e.quarter === q)?.capex ?? 0), 0);

describe('restraint scenarios', () => {
  it('with every warning at bust level, hyperscaler capex falls', () => {
    const r = runOnePath({ build, params, asOf, start, conditions: cond, theories, scenario: { signalFloor: { value: 1 } } });
    expect(totalCapex(r, addQuarters(start, 8))).toBeLessThan(totalCapex(r, start));
  });

  it('a firm re-accelerates after a demand surprise', () => {
    const r = runOnePath({ build, params, asOf, start, conditions: cond, theories, scenario: {
      signalFloor: { value: 1, until: addQuarters(start, 4) }, demandScale: { from: addQuarters(start, 4), factor: 1.5 } } });
    expect(r.events.some(e => e.kind === 'capex-turn')).toBe(true);
    expect(r.events.some(e => e.kind === 'capex-reaccelerate')).toBe(true);
  });
});

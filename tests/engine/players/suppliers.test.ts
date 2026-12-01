import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { argmaxIndex } from '../../../src/engine/games';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { supplierCapacity, supplyCapacity } from '../../../src/engine/layers/chips';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import { ADD_OPTIONS, capacityOptions, decideSuppliers, supplierContext } from '../../../src/engine/players/suppliers';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const fresh = () => initState(data, params, grid, '2026Q3');
const pick = (opts: { utility: number }[]) => ADD_OPTIONS[argmaxIndex(opts.map(o => o.utility))];

describe('supplier capacity decisions', () => {
  it('a growing backlog raises the chosen addition', () => {
    const ctx = supplierContext(fresh(), cond, params, 'tsmc');
    const calm = { ...ctx, demandUnits: ctx.capacity * 0.6, backlogUnits: 0, expectedGrowth: 0 };
    const queued = { ...ctx, demandUnits: ctx.capacity * 1.1, backlogUnits: ctx.capacity * 2, expectedGrowth: 0.05 };
    expect(pick(capacityOptions(queued, params))).toBeGreaterThan(pick(capacityOptions(calm, params)));
  });
  it('with flat demand and idle capacity it adds nothing', () => {
    const ctx = supplierContext(fresh(), cond, params, 'sk-hynix');
    expect(pick(capacityOptions({ ...ctx, demandUnits: ctx.capacity * 0.5, backlogUnits: 0, expectedGrowth: 0 }, params))).toBe(0);
  });
  it('records one payoff table per supplier', () => {
    const s = fresh();
    const recs = decideSuppliers(s, conditionsAt(cond, s.q), params, games);
    expect(recs.map(r => r.playerId).sort()).toEqual(['sk-hynix', 'tsmc']);
    expect(recs.every(r => r.game === 'payoff-table')).toBe(true);
  });
});

describe('capacity path', () => {
  it('an addition arrives exactly its lead time later and raises the ceiling', () => {
    const s = fresh();
    s.q = grid.idx('2027Q2');
    s.plan.supplierCapacityAdds = { tsmc: 0 }; // games mode: capacity after the anchor comes from decisions
    const before = supplierCapacity(s, params, 'tsmc');
    s.market.capacityAdds.push({ supplier: 'tsmc', units: 1e6, arrives: '2027Q3' });
    expect(supplierCapacity(s, params, 'tsmc')).toBe(before); // not yet arrived
    s.q = grid.idx('2027Q3');
    const s2 = fresh(); s2.q = s.q; s2.plan.supplierCapacityAdds = { tsmc: 0 };
    expect(supplierCapacity(s, params, 'tsmc')).toBeCloseTo(supplierCapacity(s2, params, 'tsmc') + 1e6, 0);
  });
  it('quarters up to the anchor keep the published path', () => {
    const s = fresh(), s2 = fresh();
    s.market.capacityAdds.push({ supplier: 'tsmc', units: 1e7, arrives: '2026Q3' }, { supplier: 'sk-hynix', units: 1e7, arrives: '2026Q3' });
    expect(supplyCapacity(s, cond, params)).toEqual(supplyCapacity(s2, cond, params));
  });
  it('the lead time is the supplier\'s lead-time parameter', () => {
    const s = fresh();
    decideSuppliers(s, conditionsAt(cond, s.q), params, games);
    for (const a of s.market.capacityAdds)
      expect(grid.idx(a.arrives) - s.q).toBe(params[a.supplier === 'tsmc' ? 'cowosLeadQuarters' : 'hbmLeadQuarters'].value);
  });
});

describe('games mode run', () => {
  it('stays balanced with supplier decisions', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.decisions.some(d => d.playerId === 'tsmc')).toBe(true);
  });
});

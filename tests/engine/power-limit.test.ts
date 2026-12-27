// AI chips are limited by new data-centre power, not by every data centre in the world (owner decision 2026-12-27).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { aiPowerRoom, powerForSales } from '../../src/engine/politics/capacity';
import { mwFor } from '../../src/engine/power/sites';
import { powerCases } from '../../src/engine/power-cases';
import { aspAt, kwAt } from '../../src/engine/supply-path';

const build = loadBuild(), params = loadParams(), grid = makeGrid(), asOf = '2026-12-19', theories = loadTheories();
const start = () => {
  const view = asOfView(build, asOf), s = initState(view, params, grid, '2026Q3'), c = buildConditions(view, grid, asOf, { params });
  s.theories = theories;
  return { s, c };
};

describe('AI power limit', () => {
  it('keeps power per dollar of chips flat, near 0.06 GW per $1B', () => {
    for (const q of ['2024Q4', '2026Q4', '2030Q4']) expect(mwFor(1e9 / aspAt(params, q), params, q) / 1000).toBeCloseTo(0.06, 3);
    expect(kwAt(params, '2030Q4')).toBeGreaterThan(2 * kwAt(params, '2026Q4'));
  });
  it('gives AI only its share of new power, and chips on the way use it up', () => {
    const { s, c } = start(), room = aiPowerRoom(s, c, params), gw = (n: number) => mwFor(n, params, '2026Q3') / 1000;
    expect(gw(room)).toBeCloseTo(params.aiShareOfNewPower.value * (powerForSales(c, params, s.q) - powerForSales(c, params, s.q - 1)), 6);
    s.pipeline.push({ owner: 'clouds', kind: 'gpus', units: room / 2, costUsd: 1, arrives: '2027Q2', soldIn: '2026Q3' });
    expect(aiPowerRoom(s, c, params)).toBeCloseTo(room / 2, 0);
  });
  it('counts a chip at the same power before and after it arrives', () => {
    const a = start(), b = start(), chip = { units: 1e6, costUsd: 1, soldIn: '2026Q3' };
    aiPowerRoom(a.s, a.c, params); aiPowerRoom(b.s, b.c, params);
    a.s.pipeline.push({ owner: 'clouds', kind: 'gpus', arrives: '2027Q2', ...chip }); b.s.market.installedGpus.push({ quarter: '2027Q2', ...chip });
    expect(aiPowerRoom(a.s, a.c, params)).toBeCloseTo(aiPowerRoom(b.s, b.c, params), 3);
  });
  it('keeps the last pace past the end of the grid instead of stopping dead', () => {
    const { c } = start(), last = grid.quarters.length - 1;
    expect(powerForSales(c, params, last) - powerForSales(c, params, last - 1)).toBeCloseTo(c.powerGw.values[last] - c.powerGw.values[last - 1], 6);
  });
  it('sells more over five years the faster data centres get built', () => {
    const sum = (x: number[]) => x.reduce((t, v) => t + v, 0);
    for (const c of powerCases({ build, params, asOf, start: '2026Q3', theories })) {
      expect(sum(c.low), c.demand).toBeLessThan(sum(c.main));
      expect(sum(c.main), c.demand).toBeLessThanOrEqual(sum(c.high) * 1.001);
      expect(sum(c.high), c.demand).toBeLessThanOrEqual(sum(c.none) * 1.001);
    }
  }, 30_000);
});

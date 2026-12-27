// Step A Task 4: regional adequacy headroom (NERC LTRA) beneath the global power line; the power line is draggable.
import { describe, expect, it } from 'vitest';
import { addQuarters } from '../../src/data/quarters';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { buildConditions, withUserPath } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { acceleratorsFor, energisedMw, initPower, powerStep, regionalHeadroomMw } from '../../src/engine/power/sites';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const view = asOfView(build, asOf);
const shipped = loadTheories();
const START = '2026Q3';

function gamesState() {
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  return s;
}

describe('regional headroom', () => {
  it('is the positive part of (anticipated − reference margin) × net internal demand, from NERC', () => {
    expect(regionalHeadroomMw(view, 'ERCOT', '2027Q2')).toBeCloseTo((30.5 - 13.75) / 100 * 82168, 0); // LTRA p. 127
    expect(regionalHeadroomMw(view, 'PJM', '2030Q2')).toBe(0); // margin below reference
    expect(regionalHeadroomMw(view, 'rest-of-world', '2030Q2')).toBe(Infinity);
  });
  it('a request bigger than the headroom left waits for grid upgrades', () => {
    const s = gamesState();
    s.power!.sites = s.power!.sites.map(x => (x.owner === 'meta' ? { ...x, region: 'MISO' } : x)); // meta's fleet in MISO
    const head = regionalHeadroomMw(view, 'MISO', START);
    s.ledger.sheets.meta.chipVintages.push({ quarter: START, units: acceleratorsFor(head + 1000, params, START), costUsd: 1 });
    const before = energisedMw(s, 'meta', s.q);
    powerStep(s, view, params, CLOUDS);
    expect(energisedMw(s, 'meta', s.q)).toBeCloseTo(before, 6);
    const wait = view.series('interconnection-duration-us').at(-1)!.value - param(params, 'defaultConnectionDelayQuarters');
    const req = s.power!.sites.find(x => x.id === `meta:req:${START}`)!;
    expect(req.energisedQuarter).toBe(addQuarters(START, wait)); // 2031Q3: beyond the 2030Q4 grid end, so stranded to 2030
    expect(req.mw).toBeGreaterThan(head);
  });
  it("a defaulted owner's requests hold no headroom (Review Focus 4)", () => {
    const s = gamesState();
    s.power!.sites = s.power!.sites.map(x => (['meta', 'oracle'].includes(x.owner) ? { ...x, region: 'MISO' } : x));
    const head = regionalHeadroomMw(view, 'MISO', START);
    s.power!.sites.push({ id: 'oracle:req:old', owner: 'oracle', region: 'MISO', connection: 'firm', mw: head, energisedQuarter: START, derate: 1, aggregate: true });
    s.defaulted.oracle = true;
    s.ledger.sheets.meta.chipVintages.push({ quarter: START, units: acceleratorsFor(500, params, START), costUsd: 1 });
    const before = energisedMw(s, 'meta', s.q);
    powerStep(s, view, params, CLOUDS);
    expect(energisedMw(s, 'meta', s.q) - before).toBeCloseTo(500, 3);
  });
  it('a power line dragged to zero gives finite, non-negative results (Review Focus 2)', () => {
    const cond = buildConditions(view, grid, asOf);
    const zero = withUserPath(cond, 'powerGw', Object.fromEntries(grid.quarters.filter(q => q >= START).map(q => [q, 0])), grid);
    const r = runOnePath({ build, params, asOf, start: START, conditions: zero, theories: shipped });
    expect(r.nvidia.every(n => Number.isFinite(n.dataCenter) && n.dataCenter >= 0)).toBe(true);
    expect(r.invariantErrors).toEqual([]);
  });
});

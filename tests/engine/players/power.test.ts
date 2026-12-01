// Step A Task 6: a cloud stuck waiting for power chooses to wait, build on-site gas, or take a non-firm connection.
import { describe, expect, it } from 'vitest';
import { addQuarters } from '../../../src/data/quarters';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { makeGrid } from '../../../src/engine/grid';
import { initState, seedCloudVintages } from '../../../src/engine/init';
import { CLOUDS } from '../../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import { param } from '../../../src/engine/params';
import { decidePower } from '../../../src/engine/players/power';
import { energisedMw, initPower } from '../../../src/engine/power/sites';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const view = asOfView(build, asOf);
const cond = buildConditions(view, grid, asOf);
const shipped = loadTheories();
const START = '2026Q3';

/** Meta with `mw` of requested power waiting `quarters` for the grid. */
function stuckCase(quarters: number, mw = 1000) {
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  s.memory['rent:meta'] = 5e9;
  s.power.sites.push({ id: `meta:req:${START}`, owner: 'meta', region: 'us-other', connection: 'firm', mw,
    energisedQuarter: addQuarters(START, quarters), derate: 1, aggregate: true });
  s.power.stuckMw.meta = mw;
  return s;
}
const choose = (s: ReturnType<typeof stuckCase>, p = params) => {
  const recs = decidePower(s, conditionsAt(cond, s.q), p, shipped);
  const r = recs.find(x => x.playerId === 'meta')!;
  return { r, label: r.options[r.chosen].label };
};

describe('stuck clouds', () => {
  // Where non-firm power would be cut entirely while the region is short, a long wait is worth building gas for.
  const noNonFirm = { ...params, nonFirmCurtailmentShare: { ...params.nonFirmCurtailmentShare, value: 1 } };
  const stressedCase = (quarters: number) => { const s = stuckCase(quarters); s.power!.stressed = { 'us-other': true }; return s; };
  it('a long wait: non-firm in a calm region (fast, rarely cut); gas where non-firm power would be cut; a one-quarter wait: wait', () => {
    expect(choose(stuckCase(16)).label).toBe('Take a non-firm connection');
    expect(choose(stressedCase(16), noNonFirm).label).toBe('Build on-site gas');
    expect(choose(stuckCase(1)).label).toBe('Wait');
  });
  it('gas energises the waiting MW within the gas build time and marks them on-site', () => {
    const s = stressedCase(16);
    choose(s, noNonFirm);
    const site = s.power!.sites.find(x => x.id === `meta:req:${START}`)!;
    expect(site.connection).toBe('onsite');
    expect(site.energisedQuarter).toBe(addQuarters(START, param(params, 'onsiteGasBuildQuarters')));
  });
  it('non-firm MW are cut by the curtailment share only while their region is stressed', () => {
    const s = stuckCase(16);
    const site = s.power!.sites.find(x => x.id === `meta:req:${START}`)!;
    site.connection = 'non-firm'; site.energisedQuarter = START;
    s.power!.stressed = { 'us-other': false };
    const calm = energisedMw(s, 'meta', s.q);
    s.power!.stressed = { 'us-other': true };
    expect(calm - energisedMw(s, 'meta', s.q)).toBeCloseTo(1000 * param(params, 'nonFirmCurtailmentShare'), 6);
  });
  it('a cloud with nothing waiting makes no power decision', () => {
    const s = stuckCase(16);
    s.power!.sites = s.power!.sites.filter(x => !x.id.includes(':req:'));
    expect(decidePower(s, conditionsAt(cond, s.q), params, shipped).some(r => r.playerId === 'meta')).toBe(false);
  });
});

// Politics Task 6 (design 2026-12-19 §5.3, §7): costs, pauses and local blocks move building.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { applyPolicyChanges, exposure, firmCostShare, holdPaused, localMultiplier, localStep } from '../../src/engine/politics/effects';
import { initPolitics } from '../../src/engine/politics/state';
import { capexOptions, hyperscalerContext } from '../../src/engine/players/hyperscalers';
import { initPower, type SiteState } from '../../src/engine/power/sites';
import { conditionsAt } from '../../src/engine/decisions';
import { runOnePath } from '../../src/engine/run';
import { buildConditions } from '../../src/engine/conditions';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const START = '2026Q4';

function at(q = START) {
  const view = asOfView(build, asOf);
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = loadTheories();
  s.power = initPower(view, s, params, CLOUDS);
  s.politics = initPolitics(view, START);
  s.q = grid.idx(q as never);
  for (const st of Object.keys(s.politics.states)) s.politics.states[st] = { policy: 'nothing', since: START };
  return { s, view };
}
const site = (id: string, owner: string, state: string | undefined, mw: number, q: string): SiteState =>
  ({ id, owner, region: state === 'TX' ? 'ERCOT' : 'PJM', ...(state ? { state } : {}), connection: 'firm', mw, energisedQuarter: q as never, derate: 1, aggregate: true });

describe('politics effects', () => {
  it('conditions raise the cost of building in that state only', () => {
    const { s } = at();
    const meta = s.power!.sites.find(x => x.id === 'meta:fleet')!;
    meta.region = 'ERCOT';
    const base = firmCostShare(s, 'meta', params);
    s.politics!.states.TX.policy = 'conditions';
    expect(firmCostShare(s, 'meta', params) - base).toBeCloseTo(params.politicsConditionsCostShare.value, 9);
    meta.region = 'WECC-CA'; // California has no conditions: only the federal grid-cost share
    expect(firmCostShare(s, 'meta', params)).toBeCloseTo(params.politicsGridCostShare.value, 9);
    // and it lowers the profit of growing capex for a firm building in Texas
    meta.region = 'ERCOT';
    const cond = conditionsAt(buildConditions(asOfView(build, asOf), grid, asOf), s.q);
    const ctx = hyperscalerContext(s, cond, params, 'meta');
    const withCost = capexOptions(ctx, 0, params, s.theories!), noCost = capexOptions({ ...ctx, politicsCost: 0 }, 0, params, s.theories!);
    expect(withCost.at(-1)!.parts.profit).toBeLessThan(noCost.at(-1)!.parts.profit);
  });

  it('a pause holds unenergised sites in that state', () => {
    const { s } = at();
    s.power!.sites.push(site('x:tx', 'meta', 'TX', 100, '2027Q2'), site('x:va', 'meta', 'VA', 100, '2027Q2'), site('x:old', 'meta', 'TX', 100, '2026Q1'));
    s.politics!.states.TX.policy = 'pause';
    holdPaused(s);
    const get = (id: string) => s.power!.sites.find(x => x.id === id)!;
    expect(get('x:tx').energisedQuarter).toBe('2027Q3');
    expect(get('x:va').energisedQuarter).toBe('2027Q2');
    expect(get('x:old').energisedQuarter).toBe('2026Q1'); // already energised
  });

  it('local risk is zero in a paused state and higher where density is high', () => {
    const { s } = at();
    s.politics!.states.TX.policy = 'pause';
    expect(localMultiplier(s, 'TX', params)).toBe(0);
    s.politics!.states.TX.policy = 'nothing';
    const before = localMultiplier(s, 'TX', params);
    s.power!.sites.push(site('dense', 'meta', 'TX', 50000, '2028Q1'));
    expect(localMultiplier(s, 'TX', params)).toBeGreaterThan(before);
    s.politics!.states.TX.policy = 'conditions';
    const cond = localMultiplier(s, 'TX', params);
    s.politics!.states.TX.policy = 'nothing';
    expect(cond).toBeCloseTo(0.7 * localMultiplier(s, 'TX', params), 9);
  });

  it('blocked MW are removed and accounted for (energised + stuck + blocked = requested)', () => {
    const { s } = at();
    s.power!.sites.push(site('meta:req:2026Q4:TX', 'meta', 'TX', 1000, '2028Q4'));
    const mine = () => s.power!.sites.filter(x => x.id.startsWith('meta:req:2026Q4:TX'));
    for (let k = 0; k < 6; k++) { localStep(s, params); s.q++; }
    const left = mine().reduce((t, x) => t + x.mw, 0);
    expect(left).toBeLessThan(1000);
    expect(left + s.politics!.blockedMw.meta).toBeCloseTo(1000, 6);
    expect(mine().some(x => x.id.includes(':delay'))).toBe(true);
    const nostate = site('meta:req:2026Q4', 'meta', undefined, 500, '2028Q4');
    s.power!.sites.push(nostate);
    localStep(s, params);
    expect(nostate.mw).toBe(500); // a site with no state faces no local block
  });

  it('exposure is the share of planned MW facing a pause, conditions or local risk, in [0, 1]', () => {
    const { s } = at();
    s.power!.sites = s.power!.sites.filter(x => x.owner !== 'meta' || x.id === 'meta:fleet');
    s.power!.sites.push(site('a', 'meta', 'TX', 100, '2028Q1'), site('b', 'meta', 'VA', 100, '2028Q1'));
    s.politics!.states.TX.policy = 'pause';
    const e = exposure(s, 'meta', params);
    expect(e).toBeGreaterThanOrEqual(0.5);
    expect(e).toBeLessThanOrEqual(1);
    s.politics!.states.TX.policy = 'nothing';
    expect(exposure(s, 'meta', params)).toBeLessThan(e);
  });

  it('policy changes appear as timeline events', () => {
    const { s } = at();
    s.politics!.states.TX = { policy: 'nothing', since: START, pending: 'pause', pendingFrom: START };
    const ev = applyPolicyChanges(s);
    expect(ev).toEqual([expect.objectContaining({ kind: 'policy-change', entityId: 'state-TX', quarter: START })]);
    expect(ev[0].reason).toMatch(/Texas|TX/);
    expect(s.politics!.states.TX.policy).toBe('pause');
  });

  it('a games run reports local blocks and keeps every quarter finite', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', theories: loadTheories() });
    expect(r.events.some(e => e.kind === 'local-block')).toBe(true);
    expect(r.invariantErrors).toEqual([]);
  });
});

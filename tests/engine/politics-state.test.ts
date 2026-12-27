// Politics Task 3 (design 2026-12-19 §5, §6): sites carry a state; new power requests follow state policy.
import { describe, expect, it } from 'vitest';
import { addQuarters } from '../../src/data/quarters';
import { asOfView, type BuildData } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { initPolitics, policyCost } from '../../src/engine/politics/state';
import { acceleratorsFor, energisedMw, initPower, powerStep } from '../../src/engine/power/sites';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const START = '2026Q4';

function gamesState(b: BuildData = build, withPolitics = true) {
  const view = asOfView(b, asOf);
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = loadTheories();
  s.power = initPower(view, s, params, CLOUDS);
  if (withPolitics) s.politics = initPolitics(view, START);
  return { s, view };
}
type S = ReturnType<typeof gamesState>['s'];
/** Give `c` a fleet in `region` and 500 MW of new GPUs, then step power once. */
function request(s: S, view: ReturnType<typeof gamesState>['view'], c: string, region: string, mw = 500) {
  s.power!.sites.find(x => x.id === `${c}:fleet`)!.region = region;
  s.ledger.sheets[c].chipVintages.push({ quarter: START, units: acceleratorsFor(mw, params, START), costUsd: 1 });
  powerStep(s, view, params, CLOUDS);
  return s.power!.sites.filter(x => x.owner === c && x.id.startsWith(`${c}:req:${START}`));
}
const total = (xs: { mw: number }[]) => xs.reduce((t, x) => t + x.mw, 0);

describe('politics state', () => {
  it('starting policies come from enacted rows known at the as-of date', () => {
    const { s } = gamesState();
    const pol = s.politics!;
    expect(pol.states.TX.policy).toBe('conditions'); // SB 6, 2025
    expect(pol.states.CA.policy).toBe('nothing');
    expect(pol.states.VA).toMatchObject({ policy: 'nothing', pending: 'conditions' }); // SCC GS-5 from 2027-01-01
    expect(pol.federal.policy).toBe('grid-cost'); // H.R. 2347, signed 2026-12-03
    const early = initPolitics(asOfView(build, '2024-12-31'), '2024Q4');
    expect(early.states.TX.policy).toBe('nothing'); // SB 6 not yet known
    expect(early.federal.policy).toBe('nothing');
  });

  it('requests split across a region\'s states by load share', () => {
    const { s, view } = gamesState();
    for (const st of Object.keys(s.politics!.states)) s.politics!.states[st] = { policy: 'nothing', since: START };
    const reqs = request(s, view, 'meta', 'PJM');
    const shares = view.estimates!.politics[asOf].stateShares.PJM;
    expect(new Set(reqs.map(x => x.state))).toEqual(new Set(Object.keys(shares)));
    for (const x of reqs) expect(x.mw / total(reqs)).toBeCloseTo(shares[x.state!], 9);
    expect(reqs.every(x => x.region === 'PJM' && x.id === `meta:req:${START}:${x.state}`)).toBe(true);
  });

  it('a paused state gets no new request MW; conditions get less', () => {
    const { s, view } = gamesState();
    s.politics!.states.VA = { policy: 'pause', since: START };
    s.politics!.states.OH = { policy: 'conditions', since: START };
    const reqs = request(s, view, 'meta', 'PJM');
    expect(reqs.find(x => x.state === 'VA')).toBeUndefined();
    const shares = view.estimates!.politics[asOf].stateShares.PJM;
    const oh = reqs.find(x => x.state === 'OH')!.mw / reqs.find(x => x.state === 'PA')!.mw;
    const g = params.politicsGridCostShare.value; // federal grid costs (H.R. 2347) apply everywhere
    expect(oh).toBeCloseTo((shares.OH / shares.PA) * (1 - g - params.politicsConditionsCostShare.value) / (1 - g), 9);
    expect(total(reqs)).toBeCloseTo(500, 6);
  });

  it('all states paused moves the request to another region or leaves it stuck, MW conserved', () => {
    const { s, view } = gamesState();
    s.politics!.states.TX = { policy: 'pause', since: START };
    s.power!.sites.push({ id: 'meta:x', owner: 'meta', region: 'WECC-NW', connection: 'firm', mw: 1, energisedQuarter: '2040Q1', derate: 1, aggregate: false });
    const before = energisedMw(s, 'meta', s.q);
    request(s, view, 'meta', 'ERCOT');
    const reqs = s.power!.sites.filter(x => x.owner === 'meta' && x.id.startsWith(`meta:req:${START}`));
    expect(reqs.every(x => x.region !== 'ERCOT')).toBe(true);
    expect(total(reqs)).toBeCloseTo(500, 6);
    // every US region the firm uses paused too: nothing placed, the shortfall stays stuck
    const b = gamesState();
    for (const st of Object.keys(b.s.politics!.states)) b.s.politics!.states[st] = { policy: 'pause', since: START };
    b.s.power!.sites = b.s.power!.sites.filter(x => x.owner !== 'meta' || x.id === 'meta:fleet');
    const left = request(b.s, b.view, 'meta', 'ERCOT');
    expect(left).toHaveLength(0);
    expect(b.s.power!.stuckMw.meta).toBeGreaterThanOrEqual(500 - 1e-6);
    expect(energisedMw(s, 'meta', s.q)).toBeGreaterThanOrEqual(before);
  });

  it('a site with no state is never hit by a state policy', () => {
    const { s, view } = gamesState();
    for (const st of Object.keys(s.politics!.states)) s.politics!.states[st] = { policy: 'pause', since: START };
    const reqs = request(s, view, 'meta', 'SERC-E'); // no model state in the Carolinas
    expect(reqs).toHaveLength(1);
    expect(reqs[0].state).toBeUndefined();
    expect(reqs[0].id).toBe(`meta:req:${START}`);
    expect(policyCost(s, undefined, params)).toBe(params.politicsGridCostShare.value); // federal only
    const named = s.power!.sites.filter(x => x.id.startsWith('ports-ohio'));
    expect(named.length).toBeGreaterThan(0);
    expect(named.every(x => x.state === 'OH')).toBe(true);
    expect(s.power!.sites.filter(x => x.id.startsWith('abilene')).every(x => x.state === undefined)).toBe(true);
  });

  it('with every policy nothing, energised MW per firm per quarter equal the run without politics (parity)', () => {
    const a = gamesState(build, true), b = gamesState(build, false);
    for (const st of Object.keys(a.s.politics!.states)) a.s.politics!.states[st] = { policy: 'nothing', since: START };
    a.s.politics!.federal = { policy: 'nothing', since: START };
    for (let k = 0; k < 8; k++) {
      for (const x of [a, b]) {
        for (const c of CLOUDS) x.s.ledger.sheets[c]?.chipVintages.push({ quarter: grid.quarters[x.s.q], units: acceleratorsFor(200 + 50 * k, params, START), costUsd: 1 });
        powerStep(x.s, x.view, params, CLOUDS);
      }
      for (const c of CLOUDS) for (let h = 0; h < 12; h++) expect(energisedMw(a.s, c, a.s.q + h)).toBeCloseTo(energisedMw(b.s, c, b.s.q + h), 6);
      a.s.q++; b.s.q++;
    }
    expect(addQuarters(START, 1)).toBe('2027Q1');
  });
});

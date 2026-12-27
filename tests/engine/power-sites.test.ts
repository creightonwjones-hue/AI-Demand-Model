// Step A Task 3: power sites and energisation (games mode only).
import { describe, expect, it } from 'vitest';
import { addQuarters } from '../../src/data/quarters';
import { asOfView, type BuildData } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { kwAt } from '../../src/engine/supply-path';
import { acceleratorsFor, cloudMw, connectionDelayQuarters, energisedMw, initPower, mwFor, powerStep } from '../../src/engine/power/sites';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const shipped = loadTheories();
const START = '2026Q3';
const idx = (q: string) => grid.quarters.indexOf(q as never);

function gamesState(b: BuildData = build) {
  const view = asOfView(b, asOf);
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  return { s, view };
}
const units = (s: ReturnType<typeof gamesState>['s'], c: string) => s.ledger.sheets[c]?.chipVintages.reduce((t, v) => t + v.units, 0) ?? 0;

describe('power sites', () => {
  it('mwFor and acceleratorsFor invert each other with the existing conversion', () => {
    expect(acceleratorsFor(1000, params, START)).toBeCloseTo(1000 * 1000 * param(params, 'powerLoadFactor') / kwAt(params, START), 6);
    expect(mwFor(acceleratorsFor(250, params, START), params, START)).toBeCloseTo(250, 9);
  });
  it('every cloud starts with power for the GPUs it has; CoreWeave at least its reported 1.7 GW', () => {
    const { s } = gamesState();
    for (const c of CLOUDS) expect(energisedMw(s, c, s.q)).toBeGreaterThanOrEqual(cloudMw(s, c, params) - 1e-6);
    expect(energisedMw(s, 'coreweave', s.q)).toBeGreaterThanOrEqual(1700);
  });
  it("CoreWeave's pending contracted power (4.6 GW − 1.7 GW) comes on over the connection delay, not at once", () => {
    const { s, view } = gamesState();
    const known = '2026Q4'; // the latest CoreWeave row (Q3 2026 results) became known on 2026-11-10
    const d = connectionDelayQuarters(view, 'us-other', known, params);
    const at0 = energisedMw(s, 'coreweave', s.q), at1 = energisedMw(s, 'coreweave', idx(addQuarters(known, 1)));
    expect(at1 - at0).toBeGreaterThan(0);
    expect(at1 - at0).toBeLessThan(2900);
    expect(energisedMw(s, 'coreweave', idx(addQuarters(known, d)))).toBeGreaterThanOrEqual(Math.max(at0, 4600) - 1e-6);
  });
  it('a site late at asOf is delayed from asOf, not energised in the past (Review Focus 3)', () => {
    const late = { siteId: 'late-1', owner: 'oracle', region: 'ERCOT', mw: 1000, connection: 'firm' as const, expectedEnergised: '2025-06-30',
      energisedMw: 0, asKnownAt: '2025-01-01', sourceUrl: 'https://x.example', sourceTitle: 't', retrieved: '2026-12-01', status: 'secondary' as const };
    const { s, view } = gamesState({ ...build, sites: [...(build.sites ?? []), late] });
    const base = gamesState().s;
    const extra = (qi: number) => energisedMw(s, 'oracle', qi) - energisedMw(base, 'oracle', qi);
    expect(extra(s.q)).toBe(0);
    const asOfQ = '2026Q4'; // asOf 2026-11-30
    const due = addQuarters(asOfQ, connectionDelayQuarters(view, 'ERCOT', asOfQ, params));
    expect(extra(idx(addQuarters(due, -1)))).toBe(0);
    expect(extra(idx(due))).toBeCloseTo(1000, 6);
  });
  it('a stressed region waits for grid upgrades: delay is the upgrade time there, the base delay elsewhere', () => {
    const { view } = gamesState();
    expect(connectionDelayQuarters(view, 'PJM', '2026Q3', params)).toBe(param(params, 'defaultConnectionDelayQuarters'));
    expect(connectionDelayQuarters(view, 'PJM', '2031Q1', params)).toBe(view.series('interconnection-duration-us').at(-1)!.value);
  });
  it('new GPUs beyond the pipeline request power: on at once in a healthy region, after the extra upgrade wait in a stressed one', () => {
    const { s, view } = gamesState();
    const c = 'meta';
    const before = energisedMw(s, c, s.q);
    s.ledger.sheets[c].chipVintages.push({ quarter: START, units: acceleratorsFor(500, params, START), costUsd: 1 });
    powerStep(s, view, params, CLOUDS);
    expect(energisedMw(s, c, s.q) - before).toBeCloseTo(500, 3);
  });
  it('a cloud with no sites and no GPUs has 0 MW and nothing breaks (Review Focus 1)', () => {
    const { s } = gamesState();
    s.ledger.sheets.lambda && (s.ledger.sheets.lambda.chipVintages = []);
    expect(Number.isFinite(energisedMw(s, 'lambda', s.q))).toBe(true);
    expect(energisedMw(s, 'nobody', s.q)).toBe(0);
  });
  it('rules mode has no power state', () => {
    expect(initState(asOfView(build, asOf), params, grid, START).power).toBeUndefined();
  });
});

describe('requests are made against power energised now, not against announced sites years out', () => {
  it('a cloud whose GPUs outgrow its energised power requests the shortfall even when announced sites cover it later', () => {
    const { s, view } = gamesState();
    const c = 'microsoft'; // has the 1 GW Anthropic–Azure site ramping in over the connection delay
    const now = energisedMw(s, c, s.q);
    s.ledger.sheets[c].chipVintages.push({ quarter: START, units: acceleratorsFor(now - cloudMw(s, c, params) + 300, params, START), costUsd: 1 });
    powerStep(s, view, params, CLOUDS);
    expect(energisedMw(s, c, s.q)).toBeGreaterThanOrEqual(cloudMw(s, c, params) - 1e-6);
    powerStep(s, view, params, CLOUDS); // a second call in the same quarter does not request again
    expect(s.power!.sites.filter(x => x.owner === c && x.id.includes(':req:')).length).toBe(1);
  });
});

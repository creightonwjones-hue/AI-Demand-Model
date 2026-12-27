// Step A Task 5: GPUs without energised power earn nothing; their contracted rent is not delivered.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS, stepClouds, usableShare } from '../../src/engine/layers/clouds';
import { stepDemand } from '../../src/engine/layers/demand';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { cloudUnits, initPower, mwFor } from '../../src/engine/power/sites';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const view = asOfView(build, asOf);
const cond = buildConditions(view, grid, asOf);
const shipped = loadTheories();
const START = '2026Q3';

function gamesState() {
  const s = initState(view, params, grid, START);
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  return s;
}
function halvePower(s: ReturnType<typeof gamesState>, cloud: string) {
  s.power!.sites = s.power!.sites.filter(x => x.owner !== cloud);
  s.power!.sites.push({ id: `${cloud}:fleet`, owner: cloud, region: 'us-other', connection: 'firm',
    mw: mwFor(cloudUnits(s, cloud, params), params) / 2, energisedQuarter: grid.quarters[0], derate: 1, aggregate: true });
}
const due = (s: ReturnType<typeof gamesState>, cloud: string) =>
  s.obligations.filter(o => o.quarter === START && o.payee === cloud && o.kind === 'compute-rent').reduce((t, o) => t + o.amountUsd, 0);

describe('stranded GPUs', () => {
  it('a cloud with half the power it needs has a usable share of one half', () => {
    const s = gamesState(); halvePower(s, 'coreweave');
    expect(usableShare(s, 'coreweave', params)).toBeCloseTo(0.5, 9);
  });
  // Alphabet has Anthropic's contracted TPU rent in 2026Q3 (CoreWeave's lab need is met by OpenAI's Microsoft contract first).
  it('earns at most half its contracted rent, the rest goes back to the labs, and it records stranded units', () => {
    const s = gamesState(); halvePower(s, 'alphabet');
    const contracted = due(s, 'alphabet');
    expect(contracted).toBeGreaterThan(0);
    const f = gamesState();
    const full = stepClouds(f, stepDemand(f, cond, params), cond, params);
    const out = stepClouds(s, stepDemand(s, cond, params), cond, params);
    expect(due(s, 'alphabet')).toBeCloseTo(contracted / 2, 0);
    // A little over half: Alphabet also rents out uncontracted compute, and wins back some of the rent it could not deliver.
    // Gemini runs in-house and Google serves it first, so its use is left out of the comparison.
    const outside = (r: typeof full) => r.rentByCloud.alphabet - r.flows.filter(x => x.kind === 'compute-rent' && x.from === 'gemini').reduce((t, x) => t + x.amountUsd, 0);
    expect(outside(out)).toBeLessThan(outside(full) * 0.6);
    expect(s.memory['stranded:alphabet']).toBeGreaterThan(0);
    expect(out.events.some(e => e.kind === 'stranded' && e.entityId === 'alphabet')).toBe(true);
    const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
    expect(total(out.rentByCloud)).toBeCloseTo(total(full.rentByCloud), -3); // labs still rent the compute elsewhere
  });
  it('rules mode: every cloud is fully usable and nothing is stranded', () => {
    const s = initState(view, params, grid, START);
    for (const c of CLOUDS) expect(usableShare(s, c, params)).toBe(1);
  });
  it('a games run reports power per cloud per forecast quarter', () => {
    const r = runOnePath({ build, params, asOf, start: START, conditions: cond, theories: shipped });
    expect(r.power?.coreweave?.length).toBe(grid.quarters.filter(q => q >= START).length);
    expect(r.power!.coreweave[0]).toMatchObject({ quarter: START });
    expect(r.power!.coreweave[0].energisedMw).toBeGreaterThanOrEqual(1700);
    expect(runOnePath({ build, params, asOf, start: START, conditions: cond }).power).toBeUndefined();
  });
});

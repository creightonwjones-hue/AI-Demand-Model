// Local bans and cancellations reach chip sales through the power limit (owner decision 2026-12-27).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { initPolitics } from '../../src/engine/politics/state';
import { powerAfterBans, powerForSales, stepHeldPower } from '../../src/engine/politics/capacity';
import { runOnePath, type EngineInput } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), grid = makeGrid(), asOf = '2026-12-19', theories = loadTheories();
const run = (x: Partial<EngineInput> = {}) => runOnePath({ build, params, asOf, start: '2026Q3', theories, ...x });
const spread = (v: number) => ({ ...params, moratoriaSpread: { ...params.moratoriaSpread, value: v } });
const total = (r: ReturnType<typeof run>) => r.nvidia.reduce((t, q) => t + q.revenue, 0);
const held = (r: ReturnType<typeof run>) => r.politics!.map(q => q.heldGw ?? 0);

describe('local bans and capacity', () => {
  it('a pause only delays power: it arrives once opposition ends', () => {
    const view = asOfView(build, asOf), s = initState(view, params, grid, '2026Q4'), c = buildConditions(view, grid, asOf, { params });
    s.theories = theories; s.politics = initPolitics(view, '2026Q4');
    for (const pause of [true, true, true]) { stepHeldPower(s, c, params, pause); s.q++; }
    expect(s.politics.held!.gw).toBeCloseTo(params.usShareOfNewPower.value * (powerForSales(c, params, s.q - 1) - powerForSales(c, params, s.q - 4)), 6);
    expect(powerAfterBans(s, 100)).toBeCloseTo(100 - s.politics.held!.gw, 9);
    s.politics.localRisk = { blockPerQuarter: 0, delayPerQuarter: 0, delayQuarters: 4 }; s.politics.moratoriaShare = 0;
    for (const st of Object.values(s.politics.states)) st.policy = 'nothing';
    stepHeldPower(s, c, params);
    expect(s.politics.held!.gw).toBe(0);
  });
  it('more bans hold back more power, and enough of them cut chip sales', () => {
    const now = run(), wide = run({ params: spread(5) });
    expect(Math.max(...held(wide))).toBeGreaterThan(Math.max(...held(now)));
    expect(total(wide)).toBeLessThan(total(now));
    expect(wide.invariantErrors).toEqual([]);
  });
  it('leaves projects already being built alone', () => {
    const r = run(), q = r.politics!.map((x, i) => [r.nvidia.filter(n => n.quarter >= '2026Q3')[i].quarter, x.heldGw ?? 0] as const);
    expect(q.filter(x => x[0] <= '2027Q4').every(x => x[1] === 0)).toBe(true);
    expect(q.some(x => x[1] > 0)).toBe(true);
  });
  it('projects that never come back leave a bigger hole than those that restart', () => {
    const back = (v: number) => Math.max(...held(run({ params: { ...params, cancelledReturnShare: { ...params.cancelledReturnShare, value: v }, restartQuarters: { ...params.restartQuarters, value: 6 } } })));
    expect(back(0)).toBeGreaterThan(back(1));
  });
  it('is off with its theory, and uses nothing before it was published', () => {
    const off = { ...theories, theories: { ...theories.theories, localBans: { ...theories.theories.localBans, enabled: false } } };
    expect(Math.max(...held(run({ theories: off })))).toBe(0);
    expect(initPolitics(asOfView(build, '2026-11-27'), '2026Q3').moratoriaShare).toBeUndefined();
  });
  it('takes the average of recent polls, not whichever came last', () => {
    expect(initPolitics(asOfView(build, asOf), '2026Q3').pollOppose).toBeCloseTo((0.75 + 0.46 + 0.65 + 0.71 + 0.57) / 5, 6);
  });
});

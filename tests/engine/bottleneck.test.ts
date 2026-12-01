// Step A Task 7: bottleneck theory — whoever owns the binding constraint gains pricing power.
import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from './games-config';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { bottleneckShareMultiplier } from '../../src/engine/layers/chips';
import { loadBuild, loadParams } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { runOnePath } from '../../src/engine/run';
import type { Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const asOf = latestBuildDate(build);
const cond = buildConditions(asOfView(build, asOf), makeGrid(), asOf);
const on = allTheoriesOn();
const off: Theories = { ...on, theories: { ...on.theories, bottleneck: { ...on.theories.bottleneck, enabled: false } } };

describe('bottleneck theory', () => {
  it('the multiplier grows with the shortfall and is capped', () => {
    const b = param(params, 'bottleneckPremium');
    expect(bottleneckShareMultiplier(100, 100, params)).toBe(1);
    expect(bottleneckShareMultiplier(150, 100, params)).toBeCloseTo(1 + b * 0.5, 12);
    expect(bottleneckShareMultiplier(1e9, 100, params)).toBeCloseTo(1 + b, 12);
  });
  it('TSMC earns more while CoWoS binds with the switch on, the same with it off', () => {
    expect(on.theories.bottleneck).toBeDefined();
    const a = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: on });
    const b = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: off });
    const bound = a.events.find(e => e.kind === 'supply-bound' && /CoWoS/.test(e.reason))!.quarter;
    const tsmc = (r: typeof a) => r.flows.filter(f => f.quarter === bound && f.to === 'tsmc').reduce((t, f) => t + f.amountUsd, 0);
    const chips = (r: typeof a) => r.flows.filter(f => f.quarter === bound && f.kind === 'chip-purchase').reduce((t, f) => t + f.amountUsd, 0);
    expect(tsmc(a) / chips(a)).toBeGreaterThan(tsmc(b) / chips(b));
  });
});

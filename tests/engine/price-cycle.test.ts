// Prices and margins that move with sales, and clouds that lose their biggest customer (owner decision 2026-12-27).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { scheduleObligations } from '../../src/engine/contracts';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { marginAt, stepPriceCycle } from '../../src/engine/price-cycle';
import { runOnePath, type EngineInput } from '../../src/engine/run';
import { tenantFactor } from '../../src/engine/tenants';

const build = loadBuild(), params = loadParams(), grid = makeGrid(), asOf = '2026-12-19', theories = loadTheories();
const view = asOfView(build, asOf);
const state = () => { const s = initState(view, params, grid, '2026Q3'); s.theories = theories; return s; };
const run = (x: Partial<EngineInput> = {}) => runOnePath({ build, params, asOf, start: '2026Q3', theories, ...x });
const without = (id: 'priceCycle' | 'tenantLoss') => ({ ...theories, theories: { ...theories.theories, [id]: { ...theories.theories[id], enabled: false } } });

describe('price cycle', () => {
  const s = state(), step = (sales: number) => { s.memory['nv:dc'] = sales; return stepPriceCycle(s, params)!; };
  it('leaves the boom path alone while sales set records', () => {
    expect(step(100e9)).toEqual({ level: 1, held: 1, writeOff: 0 });
    expect(step(110e9)).toEqual({ level: 1, held: 1, writeOff: 0 });
  });
  it('below the record: no more rises, a lower price, and unsold stock written off once', () => {
    const a = step(80e9);
    expect(a.held).toBeCloseTo(1 / (1 + param(params, 'nvidiaAspQuarterlyGrowth')), 9);
    expect(a.level).toBeCloseTo((80 / 110) ** param(params, 'priceFallPerSalesFall'), 9);
    expect(a.writeOff).toBeCloseTo(0.92 * 30e9, -3);
    expect(step(80e9).writeOff).toBe(0);
  });
  it('sales that fall only because supply ran out do not cut the price', () => {
    const t = state();
    t.memory['nv:dc'] = 100e9; stepPriceCycle(t, params);
    t.memory['nv:dc'] = 60e9; t.memory['chips:fill'] = 0.6;
    expect(stepPriceCycle(t, params)!.level).toBeCloseTo(1, 9);
    t.memory['nv:dc'] = 50e9; // orders are now down too (83 against 100), but chips are still sold out
    expect(stepPriceCycle(t, params)).toEqual({ level: 1, held: 1, writeOff: 0 });
    t.memory['nv:dc'] = 80e9; t.memory['chips:fill'] = 1;
    expect(stepPriceCycle(t, params)!.level).toBeLessThan(1);
  });
  it('a new record brings the price level back, but not the rises that were missed', () => {
    const b = step(120e9);
    expect(b.level).toBe(1);
    expect(b.held).toBeLessThan(1);
  });
  it('reproduces NVIDIA 2022: sales down 28%, margin without write-downs 65.5% to about 60%', () => {
    expect(marginAt(0.655, (5.93 / 8.29) ** 0.45)).toBeCloseTo(0.595, 1);
  });
  it('a slump cuts sales, margin and profit more than with fixed prices, and the books balance', () => {
    const scenario = { spendScale: { from: '2027Q3' as const, factor: 0.5 } };
    const a = run({ scenario }), b = run({ scenario, theories: without('priceCycle') });
    const total = (r: typeof a, k: 'revenue' | 'netIncome') => r.nvidia.reduce((t, q) => t + q[k], 0);
    expect(total(a, 'revenue')).toBeLessThan(total(b, 'revenue'));
    expect(total(a, 'netIncome')).toBeLessThan(total(b, 'netIncome'));
    expect(Math.min(...a.nvidia.filter(q => q.quarter >= '2026Q3').map(q => q.grossMargin))).toBeLessThan(0.65);
    expect(a.invariantErrors).toEqual([]);
  });
});

describe('losing the biggest customer', () => {
  const failed = (cloud: string, served = 0, market = 0.92, later = 1) => {
    const s = state();
    s.labFates = { openai: { ending: 'closes', q: s.q - later, revenue: 10e9 } };
    s.memory['fate:served:openai'] = served; s.memory['fate:market'] = market;
    return tenantFactor(s, cloud, params);
  };
  it('cuts each cloud by its own exposure, and nobody without one', () => {
    expect(tenantFactor(state(), 'microsoft', params)).toBe(1);
    expect(failed('microsoft')).toBeCloseTo((1 - 0.45 * 0.9) / 0.92, 6);
    expect(failed('oracle')).toBeLessThan(failed('microsoft'));
    expect(failed('alphabet')).toBe(1);
  });
  it('fades as the idle capacity is let to others', () => expect(failed('oracle', 0, 1, 10)).toBe(1));
  it('uses no share before it was public', () => {
    const early = initState(asOfView(build, '2026-01-27'), params, grid, '2025Q4');
    expect(Object.keys(early.memory).filter(k => k.startsWith('tenant:'))).toEqual([]);
  });
  it('OpenAI closing costs NVIDIA more than a tenth of its sales the year after', () => {
    const fy29 = (r: ReturnType<typeof run>) => r.nvidia.filter(q => q.quarter.startsWith('2028')).reduce((t, q) => t + q.revenue, 0);
    expect(fy29(run({ scenario: { labFailure: { lab: 'openai', quarter: '2027Q3', ending: 'closes' } } }))).toBeLessThan(0.9 * fy29(run()));
  });
});

describe('the Oracle contract', () => {
  const due = scheduleObligations(view.deals.filter(d => d.id === 'openai-oracle-stargate'), grid, params);
  it('ramps up evenly from 2027', () => {
    expect(due[0].quarter).toBe('2027Q1');
    expect(due[0].amountUsd).toBeCloseTo(300e9 / 210, -3);
    expect(due[1].amountUsd).toBeCloseTo(2 * due[0].amountUsd, -3);
  });
  it('does not send Oracle on an endless building spree', () => {
    const r = run(), o = r.entities.oracle.filter(q => q.quarter >= '2026Q3').map(q => q.capex);
    expect(Math.max(...o)).toBeLessThan(4 * o[0]);
  });
});

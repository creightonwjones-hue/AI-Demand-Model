import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { argmaxIndex } from '../../../src/engine/games';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { allocationFill } from '../../../src/engine/layers/chips';
import { stepFinance } from '../../../src/engine/layers/finance';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import { decideNvidia, guaranteeGame, investmentOptions, INVESTMENT_OPTIONS } from '../../../src/engine/players/nvidia';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const fresh = () => initState(data, params, grid, '2026Q3');

describe('NVIDIA pricing (Cournot / Lerner)', () => {
  it('reproduces the reported 2026Q2 margin within 3 points', () => {
    const s = fresh();
    decideNvidia(s, conditionsAt(cond, s.q), params, games);
    expect(Math.abs(s.plan.nvidia.margin! - 0.75)).toBeLessThan(0.03);
  });
  it('a higher own-chip share at the hyperscalers lowers NVIDIA\'s margin and price', () => {
    const a = fresh(), b = fresh();
    b.plan.customShare = { alphabet: 0.6, amazon: 0.6, microsoft: 0.3, meta: 0.3 };
    decideNvidia(a, conditionsAt(cond, a.q), params, games);
    decideNvidia(b, conditionsAt(cond, b.q), params, games);
    expect(b.plan.nvidia.margin!).toBeLessThan(a.plan.nvidia.margin!);
    expect(b.plan.nvidia.priceIndex).toBeLessThan(a.plan.nvidia.priceIndex);
  });
  it('charges a scarcity premium after a supply-bound quarter', () => {
    const a = fresh(), b = fresh();
    b.memory['chips:bound'] = 1;
    decideNvidia(a, conditionsAt(cond, a.q), params, games);
    decideNvidia(b, conditionsAt(cond, b.q), params, games);
    expect(b.plan.nvidia.priceIndex).toBeCloseTo(a.plan.nvidia.priceIndex * (1 + params.scarcityPremium.value), 10);
  });
});

describe('allocation when supply-bound', () => {
  it('NVIDIA-linked customers get a larger share of scarce chips', () => {
    const s = fresh();
    s.memory['chips:bound'] = 1;
    decideNvidia(s, conditionsAt(cond, s.q), params, games);
    const linked = s.nvidiaLinked.find(id => id in s.plan.nvidia.allocation)!;
    const unlinked = Object.keys(s.plan.nvidia.allocation).find(id => !s.nvidiaLinked.includes(id))!;
    expect(s.plan.nvidia.allocation[linked]).toBeGreaterThan(s.plan.nvidia.allocation[unlinked]);
    const fills = allocationFill(0.5, { [linked]: 10e9, [unlinked]: 10e9 }, s.plan.nvidia.allocation);
    expect(fills[linked]).toBeGreaterThan(fills[unlinked]);
    expect(fills[linked] * 10e9 + fills[unlinked] * 10e9).toBeLessThanOrEqual(0.5 * 20e9 + 1);
  });
});

describe('guarantees (repeated game)', () => {
  it('honours a call worth less than the trust it protects and contests one worth more', () => {
    expect(guaranteeGame(1e9, 400e9, 0.7, 10, params).choice).toBe('honour');
    expect(guaranteeGame(1e13, 400e9, 0.7, 10, params).choice).toBe('contest');
  });
  it('pays an honoured call to the guaranteed party\'s counterparty and keeps the ledger balanced', () => {
    const s = fresh();
    s.defaulted.openai = true;
    decideNvidia(s, conditionsAt(cond, s.q), params, games);
    const pay = s.plan.nvidia.guaranteePayments.find(g => g.dealId === 'nvidia-openai-ohio-backstop');
    expect(pay).toBeDefined();
    const r = stepFinance(s, [], params, {});
    expect(r.invariantErrors).toEqual([]);
    if (s.plan.nvidia.guarantees['nvidia-openai-ohio-backstop'] === 'honour')
      expect(r.flows.some(f => f.from === 'nvidia' && f.to === 'sb-energy' && f.kind === 'guarantee-payment')).toBe(true);
  });
});

describe('customer investments (Stackelberg leader)', () => {
  it('invests when the orders it induces are worth more than the stake, and not otherwise', () => {
    const big = investmentOptions(50e9, 0.75, 0.8, params);
    expect(INVESTMENT_OPTIONS[argmaxIndex(big.map(o => o.utility))]).toBeGreaterThan(0);
    const none = investmentOptions(0, 0.75, 0.8, params);
    expect(INVESTMENT_OPTIONS[argmaxIndex(none.map(o => o.utility))]).toBe(0);
  });
  it('an investment flows nvidia → customer as equity', () => {
    const s = fresh();
    s.plan.nvidia.investments = [{ customer: 'coreweave', usd: 5e9 }];
    const r = stepFinance(s, [], params, {});
    expect(r.flows.some(f => f.from === 'nvidia' && f.to === 'coreweave' && f.kind === 'equity' && f.amountUsd === 5e9)).toBe(true);
    expect(r.invariantErrors).toEqual([]);
  });
});

describe('games mode run', () => {
  it('stays balanced and records NVIDIA decisions', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.decisions.some(d => d.playerId === 'nvidia' && d.game === 'policy')).toBe(true);
    expect(r.nvidia.filter(n => n.quarter >= '2026Q3').every(n => Number.isFinite(n.grossMargin) && n.grossMargin > 0 && n.grossMargin < 1)).toBe(true);
  });
});

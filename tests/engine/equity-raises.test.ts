// Cloud equity-raise design 2026-12-20: a fourth way to cover a shortfall (issue stock, priced by the measured
// share-price drop) and a lender that rolls a loan whenever rolling pays it.
import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from './games-config';
import type { EquityEstimate } from '../../src/engine/estimates';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { afterRaise, stepFinance } from '../../src/engine/layers/finance';
import { loadBuild, loadParams } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { equityDrop, shortfallGame, type DebtCloudContext } from '../../src/engine/players/debt-clouds';
import type { GameNode } from '../../src/engine/games';
import type { Theories } from '../../src/engine/types';

const params = loadParams();
const on = allTheoriesOn();
const off: Theories = { ...on, theories: { ...on.theories, peckingOrder: { ...on.theories.peckingOrder, enabled: false } } };
const est: EquityEstimate = { a: -0.02, b: -0.5, aSe: 0.01, bSe: 0.1, events: 6, method: 'test' };
const SHORT = 5e9;
const ctx = (over: Partial<DebtCloudContext> = {}): DebtCloudContext => ({
  id: 'oracle', expectedGrowth: 0.02, reference: 0.02, rent: 5e9, ocf: 2e9, cash: 0, debt: 30e9, cashIn: 2e9, dues: 7e9,
  chipBook: 50e9, equityValue: 100e9, gpuResale: 0.5, creditOpen: true, loanRatePerQuarter: 0.02, equityEstimate: est, ...over,
});
const child = (t: GameNode, id: string) => t.children!.find(k => k.id === id)!;
const fee = () => param(params, 'equityIssueFeeRate');

describe('equity raises: the drop', () => {
  it('equityDrop scales and clamps', () => {
    expect(equityDrop(est, 0.1)).toBeCloseTo(-0.07, 12);
    expect(equityDrop(est, 2)).toBe(-0.5);
    expect(equityDrop({ ...est, a: 0.05, b: 0 }, 0.1)).toBe(0);
    expect(equityDrop(undefined, 0.1)).toBeCloseTo(-0.03, 12);
  });
});

describe('equity raises: the shortfall game', () => {
  it('issue stock payoff', () => {
    const { tree } = shortfallGame(ctx(), SHORT, params, on);
    expect(fee()).toBe(0.02);
    expect(child(tree, 'issue-stock').payoffs!.oracle).toBeCloseTo(-0.045 * 100e9 - 0.02 * SHORT, 0);
  });
  it('pecking order off costs only the fee', () => {
    const { tree } = shortfallGame(ctx(), SHORT, params, off);
    expect(child(tree, 'issue-stock').payoffs!.oracle).toBeCloseTo(-0.02 * SHORT, 0);
  });
  it('issue stock infeasible when raise exceeds value', () => {
    expect(child(shortfallGame(ctx({ equityValue: 4e9 }), SHORT, params, on).tree, 'issue-stock').infeasible).toBe(true);
    expect(child(shortfallGame(ctx({ equityValue: NaN }), SHORT, params, on).tree, 'issue-stock').infeasible).toBe(true);
  });
  it('missing equity estimate uses assumption', () => {
    const { tree } = shortfallGame(ctx({ equityEstimate: undefined }), SHORT, params, on);
    expect(child(tree, 'issue-stock').payoffs!.oracle).toBeCloseTo(-0.03 * 100e9 - 0.02 * SHORT, 0);
  });
  it('lender best-responds', () => {
    const { tree } = shortfallGame(ctx(), SHORT, params, on);
    const refi = child(tree, 'refinance'), roll = child(refi, 'roll');
    expect(roll.payoffs!.lender).toBeGreaterThan(0);
    expect(roll.prob).toBe(1);
    expect(child(refi, 'refuse').prob).toBe(0);
    expect(refi.payoffs!.oracle).toBeCloseTo(roll.payoffs!.oracle, 0);
  });
  it('lender best-responds only while credit is open', () => {
    const { tree } = shortfallGame(ctx({ creditOpen: false }), SHORT, params, on);
    const refi = child(tree, 'refinance');
    expect(child(refi, 'roll').infeasible).toBe(true);
    expect(child(refi, 'refuse').prob).toBe(1);
    expect(refi.payoffs!.oracle).toBeCloseTo(child(refi, 'refuse').payoffs!.oracle, 0);
  });
});

describe('equity raises: carrying one out', () => {
  it('market value after two raises', () => {
    expect(afterRaise(afterRaise(100e9, -0.05, 5e9), -0.06, 5e9)).toBeCloseTo((100e9 * 0.95 + 5e9) * 0.94 + 5e9, 0);
    expect(afterRaise(1e9, -0.5, 0)).toBe(0.5e9);
    expect(afterRaise(1e9, -2, 0)).toBe(0);
  });
  it('issue-stock covers the shortfall without a sale or loan', () => {
    const build = loadBuild();
    const s = initState(asOfView(build, latestBuildDate(build)), params, makeGrid(), '2026Q3');
    s.theories = on;
    s.ledger.sheets.oracle.cash = 0;
    s.plan.shortfall.oracle = 'issue-stock';
    const value0 = s.memory['float:oracle'] ?? s.memory['equity:oracle'];
    const r = stepFinance(s, [], params, { creditSpread: 1, riskFree: 4, gpuResale: 0.5 });
    const mine = r.events.filter(e => e.entityId === 'oracle');
    const raise = mine.filter(e => e.kind === 'equity-raise');
    expect(raise).toHaveLength(1);
    expect(raise[0].reason).toMatch(/Issued \$[\d.]+B of stock to meet payments due; shares fell [\d.]+%/);
    expect(mine.filter(e => e.kind === 'asset-sale' || e.kind === 'loan-draw')).toEqual([]);
    const eq = r.flows.filter(f => f.kind === 'equity' && f.to === 'oracle');
    expect(eq).toHaveLength(1);
    expect(eq[0].from).toBe('equity-market');
    expect(r.invariantErrors).toEqual([]);
    expect(s.memory['float:oracle'] ?? s.memory['equity:oracle']).not.toBe(value0);
  });
  it('a firm with no reported market value raises against the value the game priced (Nebius, Lambda)', () => {
    const build = loadBuild();
    const s = initState(asOfView(build, latestBuildDate(build)), params, makeGrid(), '2026Q3');
    s.theories = on;
    s.ledger.sheets.nebius.cash = 0;
    s.obligations = s.obligations.filter(o => o.payee !== 'nebius'); // no contracted rent coming in to cover its bills
    s.plan.shortfall.nebius = 'issue-stock';
    s.plan.issueValue.nebius = 50e9;
    const r = stepFinance(s, [], params, { creditSpread: 1, riskFree: 4, gpuResale: 0.5 });
    const mine = r.events.filter(e => e.entityId === 'nebius');
    expect(mine.filter(e => e.kind === 'equity-raise')).toHaveLength(1);
    expect(mine.filter(e => e.kind === 'loan-draw')).toEqual([]);
    expect(s.memory['float:nebius']).toBeLessThan(50e9 + r.flows.find(f => f.kind === 'equity' && f.to === 'nebius')!.amountUsd);
  });
  it('Nebius has a market value from its 20-F share count × price, known only once filed', () => {
    const build = loadBuild();
    const latest = initState(asOfView(build, latestBuildDate(build)), params, makeGrid(), '2026Q3');
    expect(latest.memory['float:nebius']).toBeCloseTo(253016971 * 141.19, -8);
    const early = initState(asOfView(build, '2025-03-31'), params, makeGrid(), '2025Q2');
    expect(early.memory['float:nebius']).toBeUndefined();
  });
});

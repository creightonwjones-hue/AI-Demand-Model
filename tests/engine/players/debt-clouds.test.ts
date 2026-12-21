import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { quantal } from '../../../src/engine/games';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { netFinancialAssets } from '../../../src/engine/ledger';
import { chipBookValue, sellGpus } from '../../../src/engine/layers/finance';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import {
  actionOptions, creditCapacity, DEBT_CLOUDS, debtCloudContext, decideDebtClouds, shortfallGame,
} from '../../../src/engine/players/debt-clouds';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const off = (th: Theories, name: string): Theories => ({ ...th, theories: { ...th.theories, [name]: { ...th.theories[name], enabled: false } } });
const fresh = () => initState(data, params, grid, '2026Q3');
const lambda = params.lambdaDebtCloud.value;
const pExpand = (opts: { utility: number }[]) => quantal(opts.map(o => o.utility), lambda)[0];

describe('debt-funded clouds: expand, hold or shrink', () => {
  it('records a decision for each operating debt-funded cloud', () => {
    const s = fresh();
    const recs = decideDebtClouds(s, conditionsAt(cond, s.q), params, games);
    const ids = DEBT_CLOUDS.filter(id => s.active[id] !== false);
    for (const id of ids) {
      expect(recs.some(r => r.playerId === id && r.question.startsWith('Expand'))).toBe(true);
      expect(['expand', 'hold', 'shrink']).toContain(s.plan.cloudAction[id]);
    }
  });

  it('a firm below its reference growth expands more often than one above it (prospect theory)', () => {
    const ctx = debtCloudContext(fresh(), cond, params, 'coreweave');
    const below = { ...ctx, reference: ctx.expectedGrowth + 0.3 };
    const above = { ...ctx, reference: ctx.expectedGrowth - 0.3 };
    expect(pExpand(actionOptions(below, params, games))).toBeGreaterThan(pExpand(actionOptions(above, params, games)));
  });

  it('without prospect theory the reference point does not matter', () => {
    const ctx = debtCloudContext(fresh(), cond, params, 'coreweave');
    const th = off(games, 'prospectTheory');
    expect(actionOptions({ ...ctx, reference: 0.5 }, params, th).map(o => o.utility))
      .toEqual(actionOptions({ ...ctx, reference: -0.5 }, params, th).map(o => o.utility));
  });
});

describe('credit capacity', () => {
  it('with the financial accelerator off it is the phase 2 multiple of rent', () => {
    const ctx = debtCloudContext(fresh(), cond, params, 'coreweave');
    expect(creditCapacity(ctx, params, off(games, 'financialAccelerator'))).toBeCloseTo(ctx.rent * params.creditCapacityMultipleOfRent.value, 0);
  });
  it('with it on, falling GPU values cut credit', () => {
    const ctx = { ...debtCloudContext(fresh(), cond, params, 'coreweave'), chipBook: 10e9 }; // clouds open with no GPUs on their books
    expect(creditCapacity({ ...ctx, gpuResale: 0.2 }, params, games)).toBeLessThan(creditCapacity({ ...ctx, gpuResale: 0.8 }, params, games));
  });
});

describe('covering a shortfall', () => {
  it('with credit shut and no collateral value it never refinances', () => {
    const ctx = { ...debtCloudContext(fresh(), cond, params, 'coreweave'), creditOpen: false, gpuResale: 0 };
    const g = shortfallGame(ctx, 5e9, params, games);
    expect(g.choice).not.toBe('refinance');
    expect(['sell-gpus', 'issue-stock', 'default']).toContain(g.choice); // issue-stock: equity-raise design 2026-12-20
    expect(g.tree.children!.map(c => c.label)).toEqual(['Refinance', 'Sell GPUs', 'Issue stock', 'Default']);
    expect(g.tree.children![0].children!.map(c => c.label)).toEqual(['Roll over', 'Refuse']);
  });
  it('with credit open and a small shortfall it refinances', () => {
    const ctx = { ...debtCloudContext(fresh(), cond, params, 'coreweave'), creditOpen: true };
    expect(shortfallGame(ctx, 0.1e9, params, games).choice).toBe('refinance');
  });

  it('a GPU sale keeps the ledger balanced and lowers the seller\'s chip book', () => {
    const s = fresh();
    s.ledger.sheets.coreweave.chipVintages.push({ quarter: '2026Q1', units: 1e5, costUsd: 10e9 });
    const before = netFinancialAssets(s.ledger), book = chipBookValue(s, 'coreweave', params);
    const r = sellGpus(s, 'coreweave', 2e9, 0.5, params);
    expect(r.proceeds).toBeCloseTo(2e9, -3);
    expect(netFinancialAssets(s.ledger)).toBeCloseTo(before, -1);
    expect(chipBookValue(s, 'coreweave', params)).toBeCloseTo(book - 4e9, -3); // sold at half of book
    expect(r.flow.kind).toBe('gpu-sale');
  });
  it('a sale cannot raise more than resale × book', () => {
    const s = fresh();
    s.ledger.sheets.lambda.chipVintages = [{ quarter: '2026Q1', units: 1, costUsd: 1e9 }];
    const book = chipBookValue(s, 'lambda', params);
    expect(sellGpus(s, 'lambda', 5e9, 0.5, params).proceeds).toBeCloseTo(0.5 * book, -3);
    expect(chipBookValue(s, 'lambda', params)).toBeCloseTo(0, -3);
  });
});

describe('games mode run', () => {
  it('stays balanced with debt-cloud decisions', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.decisions.some(d => d.playerId === 'coreweave')).toBe(true);
  });
});

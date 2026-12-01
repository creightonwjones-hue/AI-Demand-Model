// Final review (phase 4 Tasks 1–15): one test per Important finding, written to fail first.
import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from './games-config';
import { decodeState } from '../../src/app/url-state';
import { ablate } from '../../src/engine/ablation';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate, rollingBacktest } from '../../src/engine/backtest';
import { objective, validationRows } from '../../src/engine/calibrate';
import { buildConditions } from '../../src/engine/conditions';
import { conditionsAt } from '../../src/engine/decisions';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { overExtrapolationFor } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { decideDeals, realisationFactors } from '../../src/engine/players/deals';
import { DIRS, fitGovernment, govUtility } from '../../src/engine/players/government';
import { capacityOptions } from '../../src/engine/players/suppliers';
import { supplyCapacity } from '../../src/engine/layers/chips';
import { param } from '../../src/engine/params';
import { runOnePath } from '../../src/engine/run';
import type { Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games = allTheoriesOn();
const shipped = loadTheories();
const fresh = () => initState(data, params, grid, '2026Q3');
const allOn = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
const off = (th: Theories, name: string): Theories => ({ ...th, theories: { ...th.theories, [name]: { ...th.theories[name], enabled: false } } });

describe('1: locked conditions cannot be overridden by a link', () => {
  it('drops a locked condition from a shared link, with a note', () => {
    const hash = '#s=' + Buffer.from(JSON.stringify({ v: 1, overrides: { exportRegime: { '2028Q1': 1 }, creditSpread: { '2028Q1': 3 } }, quarter: '2026Q3' })).toString('base64url');
    const r = decodeState(hash, { start: '2026Q3' });
    expect(r.state.overrides).toEqual({ creditSpread: { '2028Q1': 3 } });
    expect(r.note).toBeDefined();
  });
});

describe('2: the government fit reports how many past moves its top choice predicts', () => {
  it('hitRate counts past moves where the most likely option is the actual move', () => {
    const s = fresh();
    for (const th of [games, shipped]) {
      const fit = fitGovernment(s.government!, th, params);
      const exact = s.government!.rows.filter(r => r.dir !== 0).filter(r => {
        const u = DIRS.map(d => govUtility(fit.weights, r, d, th));
        return DIRS[u.indexOf(Math.max(...u))] === r.dir;
      }).length;
      expect(fit.hitRate).toBeCloseTo(exact / fit.moves, 12);
    }
  });
});

describe('3: theories are chosen on a validation slice, not on the 2026 test quarters', () => {
  it('ablation compares validation-slice (2025Q3–Q4) error', () => {
    const rows = ablate(build, params, games, ['2025Q2']);
    const v = objective(validationRows(rollingBacktest(build, params, ['2025Q2'], games).rows));
    expect(rows[0].validationWith).toBeCloseTo(v, 10);
    expect(rows.every(r => r.validationWith !== undefined && r.validationWithout !== undefined)).toBe(true);
  });
});

describe('4: forecasts use the backtested over-extrapolation', () => {
  it('uses the calibrated value, not the untested guidance measure', () => {
    const s = fresh(); s.theories = games;
    expect(overExtrapolationFor(s, 'microsoft', params)).toBe(params.overExtrapolation.value);
    expect(overExtrapolationFor({ ...s, theories: off(games, 'extrapolativeExpectations') }, 'microsoft', params)).toBe(1);
  });
});


describe('5–6: supply keeps up and never drops to zero', () => {
  const run = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: shipped });
  // Ruling (2026-12-01): the handoff asked for ≥4 TSMC additions in the all-theories path, but there paid orders stay
  // below CoWoS capacity after 2026Q4 in both the all-theories and the shipped configuration (the backlog is the
  // bullwhip inventory target, not unmet orders), so adding nothing is right. Choices are argmax, and value, build and
  // idle cost all scale with the selling quarters, so the fix changes reported values, not choices; it is tested there.
  it('values an addition over H quarters of sales after it arrives, even when the lead is close to H', () => {
    const H = param(params, 'decisionHorizonQuarters');
    const x = { supplier: 'tsmc' as const, capacity: 1e6, pipeline: 0, lead: H - 2, demandUnits: 2e6, backlogUnits: 0, expectedGrowth: 0, revenuePerUnit: 1e4 };
    const add = capacityOptions(x, params)[1];
    const margin = 1 - param(params, 'supplierOperatingCostRatio');
    expect(add.parts.extraSales).toBeCloseTo(0.05 * 1e6 * 1e4 * margin * H, 0);
  });
  it('NVIDIA Data Center revenue stays above zero in every forecast quarter (shipped config and all theories on)', () => {
    for (const r of [run, allOn]) expect(r.nvidia.filter(n => n.quarter >= '2026Q3').every(n => n.dataCenter > 0)).toBe(true);
  });
});

describe('7: model loans respect credit limits and come from the aggregate lender', () => {
  it('no model loan when the financial accelerator already caps the cloud\'s credit', () => {
    const s = fresh();
    s.memory['unfunded:coreweave'] = 5e9;
    s.plan.creditCapacity.coreweave = 1e9;
    decideDeals(s, conditionsAt(cond, s.q), params, games);
    expect(s.plan.newDeals.some(d => d.types[0] === 'loan' && d.payees[0] === 'coreweave')).toBe(false);
  });
  it('without the accelerator a model loan is made by private-credit-other', () => {
    const s = fresh();
    s.memory['unfunded:coreweave'] = 5e9;
    decideDeals(s, conditionsAt(cond, s.q), params, games);
    const loan = s.plan.newDeals.find(d => d.types[0] === 'loan' && d.payees[0] === 'coreweave');
    expect(loan?.payers).toEqual(['private-credit-other']);
  });
});

describe('8: model leases spread across clouds', () => {
  it('leases go to more than one cloud', () => {
    const clouds = new Set(allOn.decisions.filter(d => d.game === 'bargaining' && /lease/i.test(d.question))
      .map(d => /with (\S+) at/.exec(d.reason)?.[1]));
    expect(clouds.size).toBeGreaterThan(1);
  });
});

describe('9: NVIDIA stakes go to funding-short debt-funded clouds only', () => {
  it('never in a cash-funded hyperscaler', () => {
    const stakes = allOn.decisions.filter(d => d.playerId === 'nvidia' && d.question.startsWith('Invest in'));
    expect(stakes.every(d => !/microsoft|alphabet|amazon|meta/.test(d.question))).toBe(true);
  });
});

describe('10: announced-deal realisation never scales loans', () => {
  it('has no factor for a loan deal', () => {
    const f = realisationFactors(asOfView(build, '2026-08-14'), games, params).factors;
    const loans = build.deals.filter(d => ['loan', 'spv-financing'].includes(d.types[0])).map(d => d.id);
    expect(Object.keys(f).filter(id => loans.includes(id))).toEqual([]);
  });
});

describe('6: power headroom counts GPUs shipped but not yet installed (games mode only)', () => {
  it('a huge in-transit shipment uses up the power headroom in games mode and is ignored in rules mode', () => {
    const s = fresh();
    s.pipeline.push({ owner: 'clouds', kind: 'gpus', units: 1e12, costUsd: 0, arrives: '2027Q1' });
    expect(supplyCapacity(s, cond, params).binding).not.toBe('power');
    s.theories = shipped;
    expect(supplyCapacity(s, cond, params)).toEqual({ units: 0, binding: 'power' });
  });
});

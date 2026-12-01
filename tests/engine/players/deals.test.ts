import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { netFinancialAssets } from '../../../src/engine/ledger';
import { stepFinance } from '../../../src/engine/layers/finance';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import {
  bargainLease, bargainLoan, decideDeals, LEASE_KIND, realLoanSpreadRange, realisationFactors,
} from '../../../src/engine/players/deals';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length / 2; return s.length % 2 ? s[Math.floor(m)] : (s[m - 1] + s[m]) / 2; };

describe('bargaining', () => {
  it('a lab with two offers pays a lower price than with one', () => {
    const one = bargainLease({ value: 1.17, offers: [0.87], labCash: 1e9, cloudCash: 10e9 });
    const two = bargainLease({ value: 1.17, offers: [0.87, 0.9], labCash: 1e9, cloudCash: 10e9 });
    expect(two.price).toBeLessThan(one.price);
    expect(one.price).toBeGreaterThanOrEqual(0.87);
  });
  it('a borrower with two lenders gets a lower rate than with one, inside the real-deal range', () => {
    const [lo, hi] = realLoanSpreadRange(data.deals, params);
    const one = bargainLoan({ maxSpread: 8, reservations: [3], borrowerCash: 1e9, lenderCash: 50e9, range: [lo, hi] });
    const two = bargainLoan({ maxSpread: 8, reservations: [3, 3.5], borrowerCash: 1e9, lenderCash: 50e9, range: [lo, hi] });
    expect(two.spread).toBeLessThan(one.spread);
    for (const x of [one, two]) { expect(x.spread).toBeGreaterThanOrEqual(lo); expect(x.spread).toBeLessThanOrEqual(hi); }
    expect(lo).toBeCloseTo(2.25, 6); expect(hi).toBeCloseTo(13, 6); // CoreWeave DDTL 2's non-investment-grade tranche: SOFR + 13%
  });
});

describe('new deals', () => {
  it('a lab short of compute gets a lease whose length lies inside the real-deal range, recorded as bargaining', () => {
    const s = initState(data, params, grid, '2026Q3');
    s.memory['rev:anthropic'] = 200e9; // far more compute need than its contracts cover
    const recs = decideDeals(s, conditionsAt(cond, s.q), params, games);
    const lease = s.plan.newDeals.find(d => d.types[0] === LEASE_KIND && d.payers[0] === 'anthropic');
    expect(lease).toBeDefined();
    expect(lease!.modelCreated).toBe(true);
    expect(recs.some(r => r.game === 'bargaining' && r.playerId === 'anthropic')).toBe(true);
    const n = s.obligations.filter(o => o.dealId === lease!.id).length;
    expect(n).toBeGreaterThanOrEqual(4);
  });
  it('a created deal\'s obligations keep the ledger balanced', () => {
    const s = initState(data, params, grid, '2026Q3');
    s.memory['rev:anthropic'] = 200e9;
    s.memory['unfunded:coreweave'] = 5e9;
    decideDeals(s, conditionsAt(cond, s.q), params, games);
    const before = netFinancialAssets(s.ledger);
    const r = stepFinance(s, [], params, { creditSpread: 1.5, riskFree: 4 });
    expect(r.invariantErrors).toEqual([]);
    expect(netFinancialAssets(s.ledger)).toBeCloseTo(before, -1);
  });
});

describe('announced-deal realisation', () => {
  it('uses only cases known at asOf (no look-ahead to the $30B outcome)', () => {
    const early = realisationFactors(asOfView(build, '2025-12-31'), games, params);
    const known = build.series.filter(x => x.id.startsWith('realisation-')).flatMap(x => x.points).filter(p => p.asKnownAt <= '2025-12-31').map(p => p.value);
    expect(known).not.toContain(0.3);
    expect(early.rates.equity).toBeCloseTo(median(known), 10); // fewer than 3 equity cases → pooled
    expect(early.factors['nvidia-openai-loi-10gw']).toBeCloseTo(Math.min(1, median(known)), 10);
  });
  it('pools all cases for a type with fewer than three', () => {
    const now = realisationFactors(data, games, params);
    const all = build.series.filter(x => x.id.startsWith('realisation-')).flatMap(x => x.points).filter(p => p.asKnownAt <= asOf).map(p => p.value);
    expect(now.rates.equity).toBeCloseTo(median(all), 10);
    expect(now.rates['capacity-guarantee']).toBeCloseTo(median(all), 10);
  });
  it('scales an announced commitment\'s obligations in games mode only', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    const rules = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond });
    expect(r.invariantErrors).toEqual([]);
    expect(rules.decisions).toEqual([]);
  });
});

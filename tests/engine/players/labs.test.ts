import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { obligationKey, rescheduleCommitment, type Obligation } from '../../../src/engine/contracts';
import { quantal, type GameNode } from '../../../src/engine/games';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { netFinancialAssets } from '../../../src/engine/ledger';
import { stepFinance } from '../../../src/engine/layers/finance';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import { commitmentGame, type CommitmentInput } from '../../../src/engine/players/labs';
import { vcOptions } from '../../../src/engine/players/vcs';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const games: Theories = allTheoriesOn();

const base: CommitmentInput = { lab: 'openai', counterparty: 'oracle', amountNow: 1e9, remaining: 10e9, enforceable: 'no',
  termsHidden: false, labAssets: 20e9, specificity: 0.5, needCovered: 0.5, shortShare: 0.5 }; // an over-committed lab
const child = (n: GameNode, label: string) => n.children!.find(c => c.label === label)!;
const leaves = (n: GameNode): GameNode[] => (n.children?.length ? n.children.flatMap(leaves) : [n]);

describe('lab commitment game', () => {
  it('walks away from a commitment with no hard minimum, and enforcement recovers nothing', () => {
    const g = commitmentGame(base, params, games);
    expect(g.outcome.action).toBe('walk');
    const walk = child(g.tree, 'Walk away');
    expect(child(walk, 'Enforce').payoffs!.oracle).toBeCloseTo(child(walk, 'Accept').payoffs!.oracle, 0);
  });

  it('pays or renegotiates a take-or-pay commitment with a hard minimum', () => {
    const g = commitmentGame({ ...base, enforceable: 'yes', hardMinimumRemaining: 11e9 }, params, games);
    expect(['pay', 'renegotiate']).toContain(g.outcome.action);
  });

  it('states the assumption and keeps payoffs finite when terms are hidden', () => {
    const g = commitmentGame({ ...base, enforceable: 'unknown', termsHidden: true, hardMinimumRemaining: 11e9 }, params, games);
    expect(g.assumption).toMatch(/assum/i);
    expect(leaves(g.tree).every(l => Object.values(l.payoffs!).every(Number.isFinite))).toBe(true);
  });

  it('keeps paying a commitment it fully needs, even when nothing is enforceable', () => {
    expect(commitmentGame({ ...base, needCovered: 1, shortShare: 0.05 }, params, games).outcome.action).toBe('pay');
  });

  it('renegotiated shares lie between 0 and 1', () => {
    for (const enforceable of ['yes', 'no', 'unknown'] as const) {
      const o = commitmentGame({ ...base, enforceable, hardMinimumRemaining: 11e9 }, params, games).outcome;
      expect(o.share).toBeGreaterThanOrEqual(0); expect(o.share).toBeLessThanOrEqual(1);
    }
  });
});

describe('rescheduling a commitment', () => {
  const ob = (quarter: string, amountUsd: number, dealId = 'd1'): Obligation =>
    ({ dealId, payer: 'openai', payee: 'oracle', quarter, amountUsd, kind: 'compute-rent', label: 'Rents compute' });
  const sched = [ob('2027Q1', 1e9), ob('2027Q2', 1e9), ob('2027Q3', 1e9), ob('2027Q1', 5e8, 'd2')];
  const key = obligationKey(sched[0]);
  const total = (os: Obligation[], id = 'd1') => os.filter(o => o.dealId === id).reduce((t, o) => t + o.amountUsd, 0);

  it('delay moves this quarter\'s payment one quarter later with the penalty', () => {
    const r = rescheduleCommitment(sched, key, '2027Q1', 'delay', 1, 0.05, grid);
    expect(r.find(o => o.dealId === 'd1' && o.quarter === '2027Q1')).toBeUndefined();
    expect(total(r)).toBeCloseTo(3.05e9, 0);
    expect(total(r, 'd2')).toBe(5e8);
  });
  it('renegotiate scales this and later payments to the agreed share', () =>
    expect(total(rescheduleCommitment(sched, key, '2027Q1', 'renegotiate', 0.6, 0.05, grid))).toBeCloseTo(1.8e9, 0));
  it('walk removes this and later payments', () =>
    expect(total(rescheduleCommitment(sched, key, '2027Q1', 'walk', 0, 0.05, grid))).toBe(0));

  it('delay, renegotiate and walk keep net financial assets unchanged', () => {
    for (const outcome of ['delay', 'renegotiate', 'walk'] as const) {
      const s = initState(asOfView(build, asOf), params, grid, '2026Q3');
      const o = s.obligations.find(x => x.payer === 'openai' && x.kind === 'compute-rent' && x.quarter === '2026Q3')!;
      expect(o).toBeDefined();
      s.plan.commitment[obligationKey(o)] = outcome;
      s.plan.commitmentShare[obligationKey(o)] = 0.6;
      const before = netFinancialAssets(s.ledger);
      const r = stepFinance(s, [], params, {});
      expect(r.invariantErrors).toEqual([]);
      expect(netFinancialAssets(s.ledger)).toBeCloseTo(before, -1);
      const now = s.obligations.find(x => obligationKey(x) === obligationKey(o) && x.quarter === '2026Q3');
      if (outcome === 'renegotiate') expect(now!.amountUsd).toBeCloseTo(0.6 * o.amountUsd, 0);
      else expect(now).toBeUndefined();
    }
  });
});

describe('venture capital', () => {
  const pFund = (x: Parameters<typeof vcOptions>[0]) => quantal(vcOptions(x, params, games).map(o => o.utility), params.lambdaVC.value, 1)[0];
  it('funds more often when recent rounds were funded (herding)', () =>
    expect(pFund({ revenueGrowth: 0.05, fundedShare: 0.9, vix: 18 })).toBeGreaterThan(pFund({ revenueGrowth: 0.05, fundedShare: 0.1, vix: 18 })));
  it('funds less often when markets are fearful', () =>
    expect(pFund({ revenueGrowth: 0.05, fundedShare: 0.5, vix: 40 })).toBeLessThan(pFund({ revenueGrowth: 0.05, fundedShare: 0.5, vix: 15 })));
});

describe('games mode run', () => {
  it('stays balanced with lab and VC decisions', () => {
    const cond = buildConditions(asOfView(build, asOf), grid, asOf);
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.decisions.some(d => ['openai', 'anthropic', 'spacex', 'ai-startups', 'cerebras', 'mistral'].includes(d.playerId))).toBe(true);
  });
});

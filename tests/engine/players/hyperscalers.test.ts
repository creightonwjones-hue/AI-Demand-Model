import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { argmaxIndex } from '../../../src/engine/games';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import {
  CAPEX_OPTIONS, capexOptions, customShareOptions, decideHyperscalers, hyperscalerContext, HYPERSCALERS,
} from '../../../src/engine/players/hyperscalers';
import { runOnePath } from '../../../src/engine/run';
import type { EngineParams, Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const fresh = () => { const s = initState(data, params, grid, '2026Q3'); return s; };
const withParam = (p: EngineParams, k: string, v: number): EngineParams => ({ ...p, [k]: { ...p[k], value: v } });
const chosenGrowth = (opts: { utility: number }[]) => CAPEX_OPTIONS[argmaxIndex(opts.map(o => o.utility))];
const allOff = (th: Theories): Theories =>
  ({ ...th, theories: Object.fromEntries(Object.entries(th.theories).map(([k, v]) => [k, { ...v, enabled: false }])) });

describe('hyperscaler capex race', () => {
  it('records one payoff table per hyperscaler with probabilities summing to one', () => {
    const s = fresh();
    const recs = decideHyperscalers(s, conditionsAt(cond, s.q), params, games).filter(r => r.question.startsWith('How fast'));
    expect(recs.map(r => r.playerId).sort()).toEqual([...HYPERSCALERS].sort());
    for (const r of recs) {
      expect(r.game).toBe('payoff-table');
      // A near-certain choice is stored as a one-line summary (compactRecord); otherwise probabilities sum to one.
      if (r.options.length > 1) expect(r.options.reduce((t, o) => t + o.prob, 0)).toBeCloseTo(1, 10);
      else expect(r.options[0].prob).toBeGreaterThanOrEqual(0.99);
      expect(Number.isFinite(s.plan.capexGrowth[r.playerId])).toBe(true);
    }
  });

  it('a rival jump raises a firm\'s chosen growth (the race term)', () => {
    const s = fresh();
    for (const id of HYPERSCALERS) {
      const ctx = hyperscalerContext(s, cond, params, id);
      expect(chosenGrowth(capexOptions(ctx, 0.3, params, games))).toBeGreaterThan(chosenGrowth(capexOptions(ctx, -0.2, params, games)));
    }
  });

  it('high leverage cost with debt above target lowers the choice', () => {
    const s = fresh();
    const ctx = { ...hyperscalerContext(s, cond, params, 'meta'), cash: 0, core: 0, rent: 0 };
    const levered = { ...ctx, debt: ctx.ebitda * 1, leverageTarget: 0.5 }; // above its usual leverage, below the ceiling
    const p = withParam(params, 'leverageCost', 5);
    expect(chosenGrowth(capexOptions(levered, 0, p, games))).toBeLessThan(chosenGrowth(capexOptions(ctx, 0, params, games)));
  });

  it('with every theory off and no race penalty the choice is the profit-only argmax', () => {
    const s = fresh();
    const p = withParam(params, 'behindPenalty', 0);
    for (const id of HYPERSCALERS) {
      const opts = capexOptions(hyperscalerContext(s, cond, params, id), 0.1, p, allOff(games));
      expect(argmaxIndex(opts.map(o => o.utility))).toBe(argmaxIndex(opts.map(o => o.parts.profit)));
      expect(opts.every(o => o.parts.tobinsQ === 0 && o.parts.empire === 0 && o.parts.financingRisk === 0)).toBe(true);
    }
  });
});

describe('in-house chip share', () => {
  it('stays zero for a firm without a custom-chip partner', () => {
    const s = fresh();
    decideHyperscalers(s, conditionsAt(cond, s.q), params, games);
    expect(s.plan.customShare.microsoft).toBe(0);
    expect(s.plan.customShare.meta).toBe(0);
  });

  it('moves at most 2 points per quarter', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    for (const id of ['alphabet', 'amazon']) {
      const shares = r.decisions.filter(d => d.playerId === id && d.question.startsWith('Share of chips'))
        .map(d => Number(d.reason.match(/to ([0-9.]+)%/)![1]) / 100);
      expect(shares.length).toBeGreaterThan(0);
      let prev = params.customChipShareOfBudget.value;
      for (const x of shares) { expect(Math.abs(x - prev)).toBeLessThanOrEqual(0.02 + 1e-9); prev = x; }
    }
  });

  it('options weigh cost saving, supply risk and switching cost', () => {
    const s = fresh();
    const opts = customShareOptions(hyperscalerContext(s, cond, params, 'alphabet'), params, games);
    expect(opts.map(o => o.label)).toEqual(['−2 points', 'Hold', '+2 points']);
    expect(Object.keys(opts[2].parts).sort()).toEqual(['costSaving', 'supplyRisk', 'switching']);
  });
});

describe('games mode run', () => {
  it('runs the whole grid with the ledger balanced and finite NVIDIA revenue', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.nvidia.every(n => Number.isFinite(n.revenue) && n.revenue >= 0)).toBe(true);
    expect(r.decisions.some(d => d.playerId === 'meta')).toBe(true);
  });
});

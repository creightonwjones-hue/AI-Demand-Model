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
  CAPEX_OPTIONS, capexOptions, customShareOptions, decideHyperscalers, hyperscalerContext, HYPERSCALERS, waitingPremium, capexTurn,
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

  it('in a fully contested market a rival jump raises a firm\'s chosen growth (the race term)', () => {
    const s = fresh();
    for (const id of HYPERSCALERS) {
      const ctx = { ...hyperscalerContext(s, cond, params, id), contest: 1 };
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

const solveBeta = (sigma: number, r: number, delta: number) => {
  const a = 0.5 * sigma * sigma, b = r - delta - a;
  return (-b + Math.sqrt(b * b + 4 * a * r)) / (2 * a);
};
const only = (th: Theories, on: Record<string, boolean>): Theories =>
  ({ ...th, theories: Object.fromEntries(Object.entries(th.theories).map(([k, v]) => [k, { ...v, enabled: on[k] ?? v.enabled }])) });

describe('restraint: waiting, contested race, caught out', () => {
  it('waiting premium matches a hand-solved case', () => {
    const w = waitingPremium(0.2, 0.05, 0.1, params);
    const beta = solveBeta(0.2, 0.1, 0.05);
    expect(w.beta).toBeCloseTo(beta, 10);
    expect(beta).toBeCloseTo(1.6085, 3);
    expect(w.premium).toBeCloseTo(beta / (beta - 1), 10);
    expect(w.floorBinds).toBe(false);
    expect(w.capBinds).toBe(false);
    // σ 0.3: β ≈ 1.436, premium ≈ 3.29, so the cap of 3 binds.
    const hi = waitingPremium(0.3, 0.05, 0.1, params);
    expect(hi.beta).toBeCloseTo(solveBeta(0.3, 0.1, 0.05), 10);
    expect(hi.premium).toBe(params.realOptionsPremiumCap.value);
    expect(hi.capBinds).toBe(true);
  });

  it('δ floor and premium cap bind in a boom and say so', () => {
    const w = waitingPremium(0.25, 0.5, 0.1, params);
    expect(w.floorBinds).toBe(true);
    expect(w.beta).toBeCloseTo(solveBeta(0.25, 0.1, params.realOptionsDeltaFloor.value), 10);
    expect(w.capBinds).toBe(true);
    expect(Number.isFinite(w.premium)).toBe(true);
  });

  it('σ = 0 gives a finite premium', () => {
    const w = waitingPremium(0, 0.05, 0.1, params);
    expect(w.beta).toBeCloseTo(0.1 / (0.1 - 0.05), 10);
    expect(Number.isFinite(w.premium)).toBe(true);
    const falling = waitingPremium(0, -0.1, 0.1, params); // demand shrinking: build now or never, no premium
    expect(falling.premium).toBe(1);
  });

  it('full contestedness removes the waiting premium', () => {
    const s = fresh();
    const ctx = { ...hyperscalerContext(s, cond, params, 'microsoft'), premium: { beta: 1.5, premium: 3, floorBinds: false, capBinds: true } };
    const calm = capexOptions({ ...ctx, contest: 0 }, 0, params, games);
    const hot = capexOptions({ ...ctx, contest: 1 }, 0, params, games);
    expect(hot.every(o => o.parts.waiting === 0)).toBe(true);
    expect(calm.some(o => o.parts.waiting < 0)).toBe(true);
  });

  it('switching both theories off reproduces today\'s utilities', () => {
    const s = fresh();
    const off = only(games, { realOptions: false, caughtOut: false });
    for (const id of HYPERSCALERS) {
      const ctx = { ...hyperscalerContext(s, cond, params, id), contest: 1 };
      for (const rivals of [-0.2, 0.1, 0.3]) {
        for (const [i, o] of capexOptions(ctx, rivals, params, off).entries()) {
          const g = CAPEX_OPTIONS[i];
          expect(o.parts.waiting).toBe(0);
          expect(o.parts.caughtOut).toBe(0);
          expect(o.parts.behind).toBeCloseTo(-params.behindPenalty.value * Math.max(0, rivals - g), 12);
          const today = o.parts.profit + o.parts.behind + o.parts.financingRisk + o.parts.tobinsQ + o.parts.empire;
          expect(o.utility).toBeCloseTo(today, 12);
        }
      }
    }
  });

  it('caught-out never penalises cutting capex: it falls with every cut and is zero at the deepest cut', () => {
    const s = fresh();
    for (const id of HYPERSCALERS) {
      const opts = capexOptions(hyperscalerContext(s, cond, params, id), 0, params, games);
      expect(opts[0].parts.caughtOut).toBe(0);
      expect(Object.entries(opts[0].parts).filter(([k]) => k.startsWith('caught:')).every(([, v]) => v === 0)).toBe(true);
      for (let i = 1; i < opts.length; i++) expect(opts[i].parts.caughtOut).toBeLessThanOrEqual(opts[i - 1].parts.caughtOut);
      expect(opts[2].parts.caughtOut).toBeLessThan(0); // holding a record build pace still adds capacity at risk
    }
  });

  it('caught-out parts sum to the caught-out total', () => {
    const s = fresh();
    const ctx = hyperscalerContext(s, cond, params, 'meta');
    const lit = { ...ctx, signals: { ...ctx.signals, scaled: { ...ctx.signals.scaled, powerBacklog: 0.8 } } }; // at least one sign lit
    const opts = capexOptions(lit, 0, params, games);
    const top = opts[opts.length - 1];
    const sum = Object.entries(top.parts).filter(([k]) => k.startsWith('caught:')).reduce((t, [, v]) => t + v, 0);
    expect(top.parts.caughtOut).toBeLessThan(0);
    expect(sum).toBeCloseTo(top.parts.caughtOut, 12);
    expect(top.utility).toBeCloseTo(['profit', 'waiting', 'behind', 'caughtOut', 'financingRisk', 'tobinsQ', 'empire']
      .reduce((t, k) => t + top.parts[k], 0), 12);
  });

  it('a missing demand estimate stops the run when the waiting theory is on', () => {
    const s = fresh();
    s.restraint = { asOf: s.restraint!.asOf };
    expect(() => decideHyperscalers(s, conditionsAt(cond, s.q), params, games)).toThrow(/estimate missing: demand/);
  });
});

const stub = (race: number, caution: number) => CAPEX_OPTIONS.map((g, i) => ({ label: String(g), utility: 0, parts: {
  profit: 0, behind: i === CAPEX_OPTIONS.length - 1 ? 0 : i === 2 ? -race : -race * 2, waiting: i === CAPEX_OPTIONS.length - 1 ? -caution / 2 : 0,
  caughtOut: i === CAPEX_OPTIONS.length - 1 ? -caution / 2 : 0 } }));

describe('restraint: turn and re-acceleration events', () => {
  it('a firm gets one turn event when caution first wins', () => {
    const s = fresh();
    const ctx = hyperscalerContext(s, cond, params, 'microsoft');
    expect(capexTurn(s, ctx, stub(0.2, 0.1), 3)).toBeUndefined(); // race still wins
    const e = capexTurn(s, ctx, stub(0.1, 0.3), 2)!;
    expect(e.kind).toBe('capex-turn');
    expect(e.entityId).toBe('microsoft');
    expect(e.reason).toMatch(new RegExp(`^${s.grid.quarters[s.q]} Microsoft: `));
    expect(capexTurn(s, ctx, stub(0.1, 0.3), 2)).toBeUndefined(); // only the first time
  });

  it('names "rivals no longer pulling ahead" when the market is settled', () => {
    const s = fresh();
    const ctx = { ...hyperscalerContext(s, cond, params, 'meta'), contest: 0.2 };
    expect(capexTurn(s, ctx, stub(0.1, 0.3), 2)!.reason).toMatch(/rivals no longer pulling ahead/);
  });

  it('re-acceleration needs higher chosen growth', () => {
    const s = fresh();
    const ctx = hyperscalerContext(s, cond, params, 'amazon');
    capexTurn(s, ctx, stub(0.1, 0.3), 2); // turns at Hold
    expect(capexTurn(s, ctx, stub(0.4, 0.1), 2)).toBeUndefined(); // race wins again but growth did not rise
    const e = capexTurn(s, ctx, stub(0.4, 0.1), 4)!;
    expect(e.kind).toBe('capex-reaccelerate');
    expect(capexTurn(s, ctx, stub(0.4, 0.1), 5)).toBeUndefined(); // once per re-acceleration
  });
});

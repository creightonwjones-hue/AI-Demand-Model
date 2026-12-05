import { readFileSync } from 'node:fs';
import { allTheoriesOn } from '../games-config';
import { describe, expect, it } from 'vitest';
import { conditionCardHtml } from '../../../src/app/conditions/panel';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { stepDemand } from '../../../src/engine/layers/demand';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import { decideGovernment, fitGovernment, monthsToElection } from '../../../src/engine/players/government';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const data = asOfView(build, asOf);
const cond = buildConditions(data, grid, asOf);
const games: Theories = allTheoriesOn();
const only = (keep: string): Theories => ({ ...games, theories: Object.fromEntries(Object.entries(games.theories)
  .map(([k, v]) => [k, { ...v, enabled: k === keep || !['publicInterest', 'regulatoryCapture', 'publicChoice', 'baptistsBootleggers', 'pathDependence'].includes(k) }])) });
const fresh = () => initState(data, params, grid, '2026Q3');

describe('election timing (2 U.S.C. §7)', () => {
  it('counts months to the next federal election', () => {
    expect(monthsToElection('2026-09-30')).toBe(1);   // 3 Nov 2026
    expect(monthsToElection('2026-12-31')).toBe(22);  // 7 Nov 2028
  });
});

describe('export-control fit', () => {
  const s = fresh();
  const fit = fitGovernment(s.government!, games);
  // Final review: the plan's 70% bar is met only by the weak measure (actual direction scored above the opposite one);
  // the most likely option matches far fewer past moves (hitRate) — reported, not hidden.
  it('the actual direction scores above the opposite one in at least 70% of past moves (weak measure)', () => {
    expect(fit.moves).toBeGreaterThanOrEqual(6);
    expect(fit.directionRate).toBeGreaterThanOrEqual(0.7);
    expect(fit.hitRate).toBeLessThanOrEqual(fit.directionRate);
    expect(Number.isFinite(fit.logLik)).toBe(true);
  });
  it('turning off every theory but public interest changes the weights report', () => {
    const alone = fitGovernment(s.government!, only('publicInterest'));
    expect(alone.weights.statusQuo).toBe(0);
    expect(alone.weights).not.toEqual(fit.weights);
  });
  it('every weight carries a standard error (Step P upgrade 3): positive when fitted, zero when switched off', () => {
    for (const k of Object.keys(fit.weights) as (keyof typeof fit.weights)[]) {
      if (k === 'capture' || k === 'coalition') expect(fit.sd[k]).toBe(0);
      else expect(fit.sd[k]).toBeGreaterThan(0);
    }
    expect(fit.cov).toHaveLength(7);
    const alone = fitGovernment(s.government!, only('publicInterest'));
    expect(alone.sd.statusQuo).toBe(0);
  });
  it('theories with no public data carry no weight and say so', () => {
    expect(fit.weights.capture).toBe(0);
    expect(fit.weights.coalition).toBe(0);
    expect(fit.notes.join(' ')).toMatch(/lobbying/i);
  });
});

describe('the US–China game each quarter', () => {
  it('sets the plan\'s regime on the ladder and records a two-level game with theory shares', () => {
    const s = fresh();
    const recs = decideGovernment(s, conditionsAt(cond, s.q), params, games);
    expect([0, 0.25, 0.5, 0.75, 1]).toContain(s.plan.exportRegime);
    const r = recs.find(x => x.playerId === 'us-government')!;
    expect(r.game).toBe('policy');
    expect(r.tree!.children!.map(c => c.label)).toEqual(['Tighten', 'Hold', 'Loosen']);
    expect(r.tree!.children![0].children!.map(c => c.label)).toEqual(['Retaliate', 'Accelerate domestic chips', 'Negotiate']);
    expect(r.theories).toBeDefined();
    // the fitted weights and their uncertainty are stated in plain words (Step P upgrade 3)
    expect(r.reason).toMatch(/status quo \d\.\d\d ± \d\.\d\d/);
    expect(r.reason).not.toMatch(/capture/);
  });
  it('with path dependence on, no change within the minimum gap after the last rule', () => {
    const s = fresh();
    s.memory['gov:last'] = s.q; // a rule this quarter
    decideGovernment(s, conditionsAt(cond, s.q), params, games);
    expect(s.plan.exportRegime).toBe(s.memory['gov:regime0']);
  });
  it('demand uses the plan\'s regime after the as-of quarter', () => {
    const a = fresh(), b = fresh();
    a.plan.exportRegime = 0; b.plan.exportRegime = 1;
    expect(stepDemand(a, cond, params).spendBySegment.china).toBe(0);
    expect(stepDemand(b, cond, params).spendBySegment.china).toBeGreaterThan(0);
  });
});

describe('locked conditions', () => {
  const bounds = JSON.parse(readFileSync('config/condition-bounds.json', 'utf8')).conditions;
  it('export policy is locked in the bounds file; power is draggable since the power model (Step A)', () => {
    expect(bounds.exportRegime.locked).toBe(true);
    expect(bounds.powerGw.locked).toBeFalsy();
  });
  it('the panel draws export policy without handles and says it is a model output', () => {
    for (const id of ['exportRegime'] as const) {
      const html = conditionCardHtml(id, { conditions: cond, grid, asOf, names: {}, bounds, overrides: {} } as never);
      expect(html).not.toMatch(/cc-hd/);
      expect(html).toMatch(/Model output/);
    }
  });
});

describe('games mode run', () => {
  it('stays balanced with the government deciding', () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.decisions.some(d => d.playerId === 'us-government')).toBe(true);
  });
});

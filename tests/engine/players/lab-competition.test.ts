import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../games-config';
import { asOfView } from '../../../src/engine/asof';
import { latestBuildDate } from '../../../src/engine/backtest';
import { buildConditions } from '../../../src/engine/conditions';
import { conditionsAt } from '../../../src/engine/decisions';
import { makeGrid } from '../../../src/engine/grid';
import { initState } from '../../../src/engine/init';
import { stepDemand } from '../../../src/engine/layers/demand';
import { loadBuild, loadParams, loadTheories } from '../../../src/engine/node-io';
import {
  decideLabCompetition, logitShares, openSubstitution, qualityGain, type Competition,
} from '../../../src/engine/players/lab-competition';
import { runOnePath } from '../../../src/engine/run';
import type { Theories } from '../../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const games: Theories = allTheoriesOn();
const off = (th: Theories, name: string): Theories => ({ ...th, theories: { ...th.theories, [name]: { ...th.theories[name], enabled: false } } });
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe('lab competition', () => {
  it('a challenger that out-trains the leader passes its quality and then its share', () => {
    const comp: Competition = { labs: ['leader', 'challenger'], quality: { leader: 100, challenger: 95 }, asc: { leader: 1.4, challenger: 0 },
      training: { leader: 1e9, challenger: 1e9 }, stock: { leader: 8e9, challenger: 8e9 }, openQuality: 90, openQualityGrowth: 0, openAsc: -3 };
    const b = params.scalingB.value, bq = params.betaQuality.value;
    let overtook = false;
    for (let q = 0; q < 36 && !overtook; q++) {
      comp.training.challenger *= 1.2;
      for (const l of comp.labs) { comp.quality[l] += qualityGain(comp.stock[l], comp.training[l], b); comp.stock[l] += comp.training[l]; }
      const s = logitShares(comp, bq, false);
      overtook = s.challenger > s.leader;
    }
    expect(comp.quality.challenger).toBeGreaterThan(comp.quality.leader);
    expect(overtook).toBe(true);
  });

  it('shares sum to one with the open-model option', () => {
    const s = initState(asOfView(build, asOf), params, grid, '2026Q3');
    expect(s.market.competition).toBeDefined();
    const shares = logitShares(s.market.competition!, params.betaQuality.value, true);
    expect(sum(shares)).toBeCloseTo(1, 12);
    expect(shares.open).toBeGreaterThan(0);
  });

  it('reproduces the as-of lab shares in the first quarter', () => {
    const s = initState(asOfView(build, asOf), params, grid, '2026Q3');
    const c = s.market.competition!;
    const shares = logitShares(c, params.betaQuality.value, false);
    const total = c.labs.reduce((t, l) => t + s.market.labShares[l], 0);
    for (const l of c.labs) expect(shares[l]).toBeCloseTo(s.market.labShares[l] / total, 6);
  });

  it('the open-substitution ratio is the product of its parts and can be above or below 1', () => {
    const cond = buildConditions(asOfView(build, asOf), grid, asOf);
    const o = openSubstitution(params, cond.priceElasticity.values[grid.idx('2027Q1')], 0.3);
    expect(o.ratio).toBeCloseTo(Object.values(o.parts).reduce((a, b) => a * b, 1), 12);
    const cheap = openSubstitution({ ...params, selfHostUtilisation: { ...params.selfHostUtilisation, value: 0.9 } }, 0.2, 0.05);
    const dear = openSubstitution({ ...params, selfHostUtilisation: { ...params.selfHostUtilisation, value: 0.1 } }, 0.2, 0.9);
    expect(cheap.ratio).toBeLessThan(1);
    expect(dear.ratio).toBeGreaterThan(1);
  });

  it('with labCompetition off the phase 2 drift rule is used unchanged', () => {
    const data = asOfView(build, asOf), cond = buildConditions(data, grid, asOf);
    const a = initState(data, params, grid, '2026Q3'), b = initState(data, params, grid, '2026Q3');
    expect(decideLabCompetition(a, conditionsAt(cond, a.q), params, off(games, 'labCompetition'))).toEqual([]);
    expect(JSON.stringify(stepDemand(a, cond, params))).toBe(JSON.stringify(stepDemand(b, cond, params)));
  });

  it('records one training decision per lab with quality data and a substitution summary', () => {
    const data = asOfView(build, asOf), cond = buildConditions(data, grid, asOf);
    const s = initState(data, params, grid, '2026Q3');
    const labs = [...s.market.competition!.labs]; // before any entrant joins
    const recs = decideLabCompetition(s, conditionsAt(cond, s.q), params, games);
    expect(recs.filter(r => r.question.startsWith('How much to spend on training')).map(r => r.playerId).sort()).toEqual(labs.sort());
    expect(recs.some(r => /each \$1 of work moving to open models/i.test(r.reason))).toBe(true);
  });

  it('a games-mode run stays balanced and lab revenue stays finite', () => {
    const cond = buildConditions(asOfView(build, asOf), grid, asOf);
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: games });
    expect(r.invariantErrors).toEqual([]);
    expect(r.entities.openai.every(e => Number.isFinite(e.revenue))).toBe(true);
    expect(r.flows.some(f => f.from === 'ai-customers-enterprise' && f.kind === 'compute-rent')).toBe(true); // self-hosted open models (review C2)
  });
});

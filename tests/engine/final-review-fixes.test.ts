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
    const hash = '#s=' + Buffer.from(JSON.stringify({ v: 1, overrides: { powerGw: { '2028Q1': 1 }, creditSpread: { '2028Q1': 3 } }, quarter: '2026Q3' })).toString('base64url');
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


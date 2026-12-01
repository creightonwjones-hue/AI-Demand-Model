import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from './games-config';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { overExtrapolationFor, updateExpectation } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import type { Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const games: Theories = allTheoriesOn();
const off = (name: string): Theories => ({ ...games, theories: { ...games.theories, [name]: { ...games.theories[name], enabled: false } } });
const fresh = () => initState(asOfView(build, asOf), params, grid, '2026Q3');

describe('Kalman learning', () => {
  it('after a sudden drop, expected growth falls part of the way in one quarter and most of the way within four', () => {
    const s = fresh(); s.theories = games;
    const start = 0.05, level = -0.1;
    s.expectations.microsoft = start;
    updateExpectation(s, 'microsoft', level, params);
    const one = s.expectations.microsoft;
    expect(one).toBeLessThan(start); expect(one).toBeGreaterThan(level);
    for (let k = 0; k < 3; k++) updateExpectation(s, 'microsoft', level, params);
    expect((start - s.expectations.microsoft) / (start - level)).toBeGreaterThan(0.6);
  });
  it('with kalmanLearning off the phase 2 update is used unchanged', () => {
    const s = fresh(); s.theories = off('kalmanLearning');
    s.expectations.microsoft = 0.05;
    updateExpectation(s, 'microsoft', -0.1, params);
    expect(s.expectations.microsoft).toBeCloseTo(0.05 + params.expectationGain.value * (-0.1 - 0.05), 12);
  });
  it('rules mode (no theories on the state) uses the phase 2 update', () => {
    const s = fresh();
    s.expectations.microsoft = 0.05;
    updateExpectation(s, 'microsoft', -0.1, params);
    expect(s.expectations.microsoft).toBeCloseTo(0.05 + params.expectationGain.value * (-0.15), 12);
  });
});

describe('measured over-extrapolation', () => {
  it('is measured from capex guidance where the guided year is mostly reported, else the calibrated value', () => {
    const s = fresh(); s.theories = games;
    const measured = ['microsoft', 'alphabet', 'amazon', 'meta'].map(id => overExtrapolationFor(s, id, params));
    expect(measured.every(x => Number.isFinite(x) && x > 0)).toBe(true);
    expect(measured.some(x => x !== params.overExtrapolation.value)).toBe(true);
    expect(overExtrapolationFor(s, 'coreweave', params)).toBe(params.overExtrapolation.value);
  });
  it('is 1 with extrapolative expectations off and the calibrated value in rules mode', () => {
    const s = fresh();
    expect(overExtrapolationFor(s, 'microsoft', params)).toBe(params.overExtrapolation.value);
    s.theories = off('extrapolativeExpectations');
    expect(overExtrapolationFor(s, 'microsoft', params)).toBe(1);
  });
});

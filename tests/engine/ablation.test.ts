import { readFileSync } from 'node:fs';
import { allTheoriesOn } from './games-config';
import { describe, expect, it } from 'vitest';
import { ablate, backtestGate } from '../../src/engine/ablation';
import { rollingBacktest } from '../../src/engine/backtest';
import { ALL_ORIGINS, calibrateDecisions } from '../../src/engine/calibrate';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import type { Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const theories = loadTheories();
const games: Theories = allTheoriesOn();
const ORIGINS = ['2025Q2', '2025Q4'] as const;

describe('theory ablation', () => {
  const rows = ablate(build, params, games, [...ORIGINS]);
  it('returns one row per theory', () => expect(rows.map(r => r.theory).sort()).toEqual(Object.keys(theories.theories).sort()));
  it('does not keep a theory whose switch changes nothing', () => {
    const capture = rows.find(r => r.theory === 'regulatoryCapture')!; // no lobbying data: the term is always zero
    expect(capture.validationWithout).toBeCloseTo(capture.validationWith, 10);
    expect(capture.kept).toBe(false);
  });
  it('keeps a theory only when removing it worsens validation error by at least half a point', () =>
    expect(rows.every(r => r.kept === (r.validationWithout - r.validationWith >= 0.5))).toBe(true));
});

describe('backtest gate', () => {
  const pass = { modelMape: 10, naiveMape: 20, driftMape: 15, etsMape: 12, beatsAllBenchmarks: true, n: 5 };
  const fail = { ...pass, modelMape: 13, beatsAllBenchmarks: false };
  it('passes only when NVIDIA revenue, Data Center and hyperscaler capex all beat every benchmark', () => {
    expect(backtestGate({ nvidiaRevenue: pass, nvidiaDataCenter: pass, hyperscalerCapex: pass } as never).pass).toBe(true);
    expect(backtestGate({ nvidiaRevenue: pass, nvidiaDataCenter: fail, hyperscalerCapex: pass } as never).pass).toBe(false);
  });
  it('rules mode reproduces the committed phase 3 backtest numbers', () => {
    const committed = JSON.parse(readFileSync('data/build/backtest-rules.json', 'utf8'));
    const r = rollingBacktest(build, params, ALL_ORIGINS, { ...theories, decisionsMode: 'rules' });
    expect(r.rows.map(x => x.model)).toEqual(committed.rows.map((x: { model: number }) => x.model));
  });
});

describe('decision calibration', () => {
  it('searches inside each parameter\'s bounds and reports fit and held-out error', () => {
    const res = calibrateDecisions(build, params, ['behindPenalty'], games, { points: 3, sweeps: 1, origins: ['2024Q4', ...ORIGINS] });
    const v = res.best.behindPenalty.value;
    expect(v).toBeGreaterThanOrEqual(params.behindPenalty.min!);
    expect(v).toBeLessThanOrEqual(params.behindPenalty.max!);
    expect(Number.isFinite(res.fitMape)).toBe(true);
    expect(res.tried).toBe(3);
  });
});

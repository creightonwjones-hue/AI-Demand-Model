// Step P Task 2: splitting rollingBacktest into backtestPaths (model forecasts) + scoring leaves its results unchanged.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backtestPaths } from '../../src/engine/backtest-paths';
import { rollingBacktest } from '../../src/engine/backtest';
import { ALL_ORIGINS } from '../../src/engine/calibrate';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';

const build = loadBuild(), params = loadParams(), shipped = loadTheories();
const snap = (f: string) => JSON.parse(readFileSync(`tests/engine/fixtures/${f}`, 'utf8'));

describe('backtestPaths', () => {
  it('rollingBacktest is unchanged (rules and shipped games, all origins)', () => {
    expect(JSON.parse(JSON.stringify(rollingBacktest(build, params, ALL_ORIGINS, { ...shipped, decisionsMode: 'rules' })))).toEqual(snap('rolling-backtest-rules.json'));
    expect(JSON.parse(JSON.stringify(rollingBacktest(build, params, ALL_ORIGINS, shipped)))).toEqual(snap('rolling-backtest-games.json'));
  });
  it('gives each origin its history and model forecasts per target', () => {
    const [o] = backtestPaths(build, params, ['2025Q1'], shipped);
    expect(o.origin).toBe('2025Q1');
    expect(o.targets.nvidiaRevenue!.hist.length).toBeGreaterThan(0);
    expect(o.targets.nvidiaRevenue!.steps[0]).toMatchObject({ horizon: 1, quarter: '2025Q2' });
  });
});

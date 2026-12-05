// Step P: the engine's side of the rolling backtest (scoring is in python/aidm/backtest).
import { describe, expect, it } from 'vitest';
import { backtestPaths } from '../../src/engine/backtest-paths';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';

const build = loadBuild(), params = loadParams(), shipped = loadTheories();

describe('backtestPaths', () => {
  it('gives each origin its history and model forecasts per target', () => {
    const [o] = backtestPaths(build, params, ['2025Q1'], shipped);
    expect(o.origin).toBe('2025Q1');
    expect(o.targets.nvidiaRevenue!.hist.length).toBeGreaterThan(0);
    expect(o.targets.nvidiaRevenue!.steps[0]).toMatchObject({ horizon: 1, quarter: '2025Q2' });
  });
});

// Step P Task 6: the engine reads Python's precomputed estimates and never estimates them itself (Review Focus 4).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { conditionEstimate, governmentFit, realisationRates } from '../../src/engine/estimates';
import { loadBuild } from '../../src/engine/node-io';

const build = loadBuild();
const latest = latestBuildDate(build);

describe('precomputed estimates', () => {
  it('a missing key stops the run with a message naming it', () => {
    expect(() => governmentFit(build.estimates, '2020-01-01', '2020Q2', '111')).toThrow('estimate missing: government|2020-01-01|2020Q2|111 — run npm run data:build');
    expect(() => conditionEstimate(asOfView(build, '2020-01-02'), 'creditSpread')).toThrow('estimate missing: conditions|2020-01-02|creditSpread');
    expect(() => conditionEstimate(asOfView({ ...build, estimates: undefined }, latest), 'creditSpread')).toThrow(/estimate missing/);
  });
  it('realisation rates are a step function: any as-of date gets the rates known then', () => {
    expect(realisationRates(asOfView(build, '2023-01-01')).rates.equity).toBe(1);
    expect(realisationRates(asOfView(build, latest)).rates.equity).toBeCloseTo(0.71, 10);
  });
  it('the pipeline keys are all present', () => {
    expect(Object.keys(build.estimates!.government).filter(k => k.startsWith(`${latest}|`)).length).toBe(8);
    expect(Object.keys(build.estimates!.conditions)).toContain(latest);
  });
});

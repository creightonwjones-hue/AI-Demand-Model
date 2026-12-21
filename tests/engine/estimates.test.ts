// Step P Task 6: the engine reads Python's precomputed estimates and never estimates them itself (Review Focus 4).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { ASSUMED_EQUITY_DROP, bustRanges, conditionEstimate, demandEstimate, governmentFit, investorEstimate, politicsEstimate, realisationRates } from '../../src/engine/estimates';
import { loadBuild } from '../../src/engine/node-io';

const build = loadBuild();
const latest = latestBuildDate(build);

describe('precomputed estimates', () => {
  it('the equity-raise drop is estimated at the latest date and assumed before any raise (equity-raise design 2026-12-20)', () => {
    const e = build.estimates!.equity![latest];
    expect(e.events).toBeGreaterThanOrEqual(6);
    expect(e.a).toBeLessThanOrEqual(0);
    expect(ASSUMED_EQUITY_DROP.a).toBe(-0.03);
  });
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
  // Restraint design 2026-12-19: demand volatility and drift, investor reaction and bust shapes come from Python.
  it('politics estimates name the missing key and split each region over its states', () => {
    expect(() => politicsEstimate(build.estimates, '2020-01-01')).toThrow('estimate missing: politics|2020-01-01');
    const p = politicsEstimate(build.estimates, latest);
    expect(p.stateShares.ERCOT).toEqual({ TX: 1 });
    expect(Object.values(p.stateShares.PJM).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(p.localRisk.blockPerQuarter).toBeGreaterThan(0);
  });

  it('demand and investor estimates name the missing key', () => {
    expect(() => demandEstimate(build.estimates, '2020-01-01', 'microsoft')).toThrow('estimate missing: demand|2020-01-01|microsoft');
    expect(() => investorEstimate(build.estimates, latest, 'oracle')).toThrow(`estimate missing: investor|${latest}|oracle`);
    expect(demandEstimate(build.estimates, latest, 'amazon').sigma).toBeGreaterThan(0);
    expect(investorEstimate(build.estimates, latest, 'meta').method).toBe('event study');
    const r = bustRanges(build.estimates);
    expect(r.peakToTrough[0]).toBeLessThan(r.peakToTrough[1]);
  });
});

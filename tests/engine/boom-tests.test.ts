// True-forecast and false-alarm tests of the spending rule (src/engine/boom-tests.ts, 2026-12-24).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { boom, boomReport, calls, deepestFall, forecast, isCrash, telecomForecast } from '../../src/engine/boom-tests';
import { industryErrors, measuredBand, parseGrowers, parseHistory } from '../../src/engine/demand-errors';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';
import { parseTelecom } from '../../src/engine/telecom-test';

const read = (f: string) => parseTelecom(readFileSync(`data/manual/${f}.csv`, 'utf8'));
const text = (f: string) => readFileSync(`data/manual/${f}.csv`, 'utf8');
const history = parseHistory(text('demand-history')), growers = parseGrowers(text('fast-growers'));
const params = loadParams(), th = loadTheories(), telecom = read('telecom-bust'), booms = read('boom-tests');

describe('boom tests', () => {
  it('the saved report is up to date (npm run engine:booms)', () => {
    const round = (_: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
    expect(JSON.parse(JSON.stringify(boomReport(telecom, booms, params, th, history, growers), round))).toEqual(JSON.parse(readFileSync('data/build/boom-tests.json', 'utf8')));
  });
  it('a forecast from the end of 1999 uses nothing later', () => {
    const later = telecom.map(r => (r.period.slice(0, 4) > '1999' ? { ...r, value: r.value * 3 } : r));
    expect(telecomForecast(later, 1999, params, th, 'model')).toEqual(telecomForecast(telecom, 1999, params, th, 'model'));
  });
  it('calls made with forecast demand use nothing after their start', () => {
    const s = boom(booms, 'cloud'), o = 10;
    const later = { ...s, demand: s.demand.map((v, i) => (i > o + 1 ? v * 3 : v)), buying: s.buying.map((v, i) => (i > o ? v * 3 : v)) };
    const at = (x: typeof s) => calls(x, params, th, 'model').find(c => c.from === s.quarters[o])!.predicted;
    expect(at(later)).toBe(at(s));
  });
  it('every quarter is present in each boom', () => {
    for (const c of ['cloud', 'aws', 'online-shopping', 'mobile']) {
      const n = boom(booms, c).quarters.map(q => Number(q.slice(0, 4)) * 4 + Number(q[5]));
      expect(n.every((v, i) => i === 0 || v === n[i - 1] + 1), c).toBe(true);
    }
  });
  it('a cut of exactly 20% is a crash; growth settles at the long-run rate', () => {
    expect(isCrash(deepestFall([100, 80], 0))).toBe(true);
    expect(isCrash(deepestFall([100, 81], 0))).toBe(false);
    const f = forecast(100, 0.2, 60, params);
    expect(f[59] / f[58]).toBeCloseTo(1.04, 3);
  });
  it('demand errors: a series that follows the forecast has none, and a series can be left out', () => {
    const path = [80, 100, ...[4, 8, 12].map(h => forecast(100, Math.log(100 / 80) / 4, h, params)[h - 1])];
    const rows = path.map((value, i) => ({ series: 'x', year: 2000 + i, value }));
    expect(industryErrors(rows.slice(0, 3), params, forecast)[4].mid).toBeCloseTo(0);
    const with2 = [...rows, ...history], all = industryErrors(history, params, forecast);
    expect(industryErrors(with2, params, forecast, ['x'])).toEqual(all);
    expect(measuredBand(all, 1, 8)).toBeCloseTo(Math.exp(all[8].high));
    expect(measuredBand(all, -1, 12)).toBeCloseTo(Math.exp(all[12].low));
  });
  it('fast growers are picked by growth alone and listed once a quarter', () => {
    expect(growers.every(g => g.growth >= 0.1 && g.growth <= 1.5 && g.revenue >= 25e6)).toBe(true);
    expect(new Set(growers.map(g => `${g.company} ${g.quarter} ${g.revenue}`)).size).toBe(growers.length);
  });
  it("a run uses its own settings for the demand forecast, not the defaults", () => {
    const slow = structuredClone(params) as any;
    slow.aiSpendGrowthHalfLifeQuarters.value = 1.5;
    const y2030 = (p: typeof params) => runOnePath({ build: loadBuild(), params: p, asOf: '2026-12-19', start: '2026Q3', theories: th })
      .nvidia.filter(q => q.quarter.startsWith('2030')).reduce((t, q) => t + q.revenue, 0);
    expect(y2030(slow)).toBeLessThan(0.8 * y2030(params));
  });
});

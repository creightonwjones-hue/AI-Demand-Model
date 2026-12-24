// True-forecast and false-alarm tests of the spending rule (src/engine/boom-tests.ts, 2026-12-24).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { boom, boomReport, calls, deepestFall, forecast, isCrash, telecomForecast } from '../../src/engine/boom-tests';
import { loadParams, loadTheories } from '../../src/engine/node-io';
import { parseTelecom } from '../../src/engine/telecom-test';

const read = (f: string) => parseTelecom(readFileSync(`data/manual/${f}.csv`, 'utf8'));
const params = loadParams(), th = loadTheories(), telecom = read('telecom-bust'), booms = read('boom-tests');

describe('boom tests', () => {
  it('the saved report is up to date (npm run engine:booms)', () => {
    const round = (_: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
    expect(JSON.parse(JSON.stringify(boomReport(telecom, booms, params, th), round))).toEqual(JSON.parse(readFileSync('data/build/boom-tests.json', 'utf8')));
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
});

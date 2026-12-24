import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { bustShape, carrierChecks, carrierSpending, demandLevel, parseTelecom, quarterly, telecomReport, TELECOM_QUARTERS, withoutTheories } from '../../src/engine/telecom-test';

const rows = parseTelecom(readFileSync('data/manual/telecom-bust.csv', 'utf8'));
const params = loadParams(), theories = loadTheories();

describe('telecom bust test', () => {
  it('measures a bust: peak, falls after it and trough', () => {
    const b = bustShape([100, 120, 90, 80, 85, 60], ['a', 'b', 'c', 'd', 'e', 'f'], 'c');
    expect(b.peak).toBe('b');
    expect(b.fall4).toBeCloseTo(0.5);
    expect(b.fall).toBeCloseTo(0.5);
    expect(b.trough).toBe('f');
  });
  it('real sales: shipments peaked in 2000Q3 and fell 45%', () => {
    const b = bustShape(quarterly(rows, 'equipment-shipments'), TELECOM_QUARTERS, '2001Q4');
    expect(b.peak).toBe('2000Q3');
    expect(b.fall).toBeCloseTo(0.45, 1);
  });
  it('the demand anchor makes spending turn down near the real peak; without it nothing turns', () => {
    const d = demandLevel(rows, 'telecom-revenue');
    const on = bustShape(carrierSpending(d, 5000, params, theories), TELECOM_QUARTERS, '2001Q4');
    expect(['2000Q1', '2000Q2', '2000Q3', '2000Q4', '2001Q1']).toContain(on.peak);
    expect(on.fall).toBeGreaterThan(0.15);
    expect(bustShape(carrierSpending(d, 5000, params, withoutTheories(theories, 'demandAnchor')), TELECOM_QUARTERS, '2001Q4').fall).toBe(0);
  });
  it('caution, fitted to past busts, cannot influence the spending rule here', () => {
    const d = demandLevel(rows, 'telecom-revenue');
    expect(carrierSpending(d, 5000, params, withoutTheories(theories, 'realOptions', 'caughtOut'))).toEqual(carrierSpending(d, 5000, params, theories));
  });
  it('the rating ladder sorts most carriers right on their 2000 accounts; the misses are known', () => {
    const cs = carrierChecks(readFileSync('data/manual/telecom-carriers.csv', 'utf8'), params);
    expect(cs).toHaveLength(12);
    expect(cs.filter(c => !c.right).map(c => c.carrier).sort()).toEqual(['global-crossing', 'nextel', 'worldcom']);
  });
  it('the saved report is up to date and the whole-model books balance', () => {
    const r = telecomReport(loadBuild(), params, theories, rows, '2026-12-19', '2026Q3');
    const saved = JSON.parse(readFileSync('data/build/telecom-test.json', 'utf8'));
    expect(saved.rule.main.fall).toBeCloseTo(r.rule.main.fall, 4);
    expect(saved.wholeModel.cautionOn.bust.fall).toBeCloseTo(r.wholeModel.cautionOn.bust.fall, 4);
    expect(r.wholeModel.cautionOn.invariantErrors).toEqual([]);
  });
});

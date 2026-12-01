import { readFileSync } from 'node:fs';
import { allTheoriesOn } from './games-config';
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { buildConditions, withUserPath } from '../../src/engine/conditions';
import { compactRecord, conditionsAt, makeRecord, parseTheories, theoryOn } from '../../src/engine/decisions';
import { makeGrid } from '../../src/engine/grid';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath, type EngineInput } from '../../src/engine/run';
import type { Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
// The phase 2 rules reference (data/build/engine-baseline.json follows config/theories.json, which may be games mode).
const committed = JSON.parse(readFileSync('data/build/engine-baseline-rules.json', 'utf8'));
const asOf = latestBuildDate(build);
const base = buildConditions(asOfView(build, asOf), grid, asOf);
const games: Theories = allTheoriesOn();
const rules: Theories = { ...loadTheories(), decisionsMode: 'rules' };
const input: EngineInput = { build, params, asOf, start: committed.start, conditions: base, theories: games };

const strip = (r: Record<string, unknown>) => {
  const { decisions: _d, overfitWarning: _o, comparisons: _c, ...rest } = r;
  return JSON.parse(JSON.stringify(rest));
};

describe('decision step', () => {
  it('rules mode reproduces the phase 2 run exactly', () => {
    const r = runOnePath({ ...input, theories: rules });
    expect(r.decisions).toEqual([]);
    expect(JSON.stringify(strip(r as never))).toBe(JSON.stringify(strip(committed)));
  });

  it('a dragged condition after q never changes decisions at or before q', () => {
    const a = runOnePath(input);
    const b = runOnePath({ ...input, conditions: withUserPath(base, 'creditSpread', { '2029Q1': 25 }) });
    expect(a.decisions.filter(d => d.quarter < '2029Q1')).toEqual(b.decisions.filter(d => d.quarter < '2029Q1'));
  });

  it('records decisions compactly', () => {
    expect(JSON.stringify(runOnePath(input).decisions).length).toBeLessThan(2e6);
  });
});

describe('players see no future path', () => {
  it('conditionsAt holds every later quarter at the current value', () => {
    const dragged = withUserPath(base, 'creditSpread', { '2029Q1': 25 });
    const qi = grid.idx('2027Q2');
    const seen = conditionsAt(dragged, qi);
    expect(seen.creditSpread.values.slice(qi)).toEqual(Array(grid.quarters.length - qi).fill(dragged.creditSpread.values[qi]));
    expect(seen.creditSpread.values.slice(0, qi + 1)).toEqual(dragged.creditSpread.values.slice(0, qi + 1));
    expect(conditionsAt(base, qi)).toEqual(conditionsAt(dragged, qi));
  });
});

describe('decision records', () => {
  const rec = makeRecord({ quarter: '2027Q1', playerId: 'x', game: 'payoff-table', question: 'How much?', lambda: 2,
    options: [{ label: 'A', utility: 1, parts: { profit: 1 } }, { label: 'B', utility: 2, parts: { profit: 2 } }],
    reason: o => `Chose ${o.label}` });
  it('sets probabilities that sum to one and picks the most likely option', () => {
    expect(rec.options.reduce((t, o) => t + o.prob, 0)).toBeCloseTo(1, 12);
    expect(rec.chosen).toBe(1);
    expect(rec.reason).toBe('Chose B');
  });
  it('keeps a record finite when utilities are degenerate', () => {
    const r = makeRecord({ quarter: '2027Q1', playerId: 'x', game: 'policy', question: '?', lambda: 5,
      options: [{ label: 'A', utility: NaN, parts: {} }, { label: 'B', utility: NaN, parts: {} }], reason: () => 'tie' });
    expect(r.options.map(o => o.prob)).toEqual([0.5, 0.5]);
    expect(r.options.every(o => Number.isFinite(o.utility))).toBe(true);
    expect(r.chosen).toBe(0);
  });
  it('compacts a trivial decision to a summary line', () => {
    const t = makeRecord({ quarter: '2027Q1', playerId: 'x', game: 'payoff-table', question: '?', lambda: 50,
      options: [{ label: 'A', utility: 0, parts: {} }, { label: 'B', utility: 100, parts: {} }], reason: () => 'easy',
      table: { rowLabel: 'Own', colLabels: ['c'], rows: [{ label: 'A', cells: [0] }, { label: 'B', cells: [100] }], chosen: [1, 0] } });
    const c = compactRecord(t, false);
    expect(c.table).toBeUndefined();
    expect(c.options).toHaveLength(1);
    expect(c.options[0].label).toBe('B');
    expect(compactRecord(t, true).table).toBeDefined(); // a shortfall keeps the full record
    expect(compactRecord(rec, false)).toBe(rec);          // not trivial: unchanged
  });
});

describe('theory switches', () => {
  it('reads config/theories.json and turns switches into 1 or 0', () => {
    const th = loadTheories();
    expect(['games', 'rules']).toContain(th.decisionsMode);
    expect(Object.keys(th.theories)).toEqual(expect.arrayContaining(['peckingOrder', 'prospectTheory', 'labCompetition', 'pathDependence']));
    expect(theoryOn({ decisionsMode: 'games', theories: { a: { enabled: false, where: '', note: '' } } }, 'a')).toBe(0);
    expect(theoryOn(th, 'notATheory')).toBe(0);
  });
  it('rejects a malformed file', () => expect(() => parseTheories({ decisionsMode: 'maybe', theories: {} })).toThrow());
});

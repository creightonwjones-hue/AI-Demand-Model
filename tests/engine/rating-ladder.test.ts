// Rating ladder (owner decision 2026-12-22): a firm's debt against its yearly cash flow sets its credit grade, the grade
// sets what it pays on new loans, and lenders stop past the last step.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { creditGrade, gradeOf, GRADES, loanRatePct } from '../../src/engine/credit-rating';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { actionOptions, debtCloudContext } from '../../src/engine/players/debt-clouds';
import { runOnePath } from '../../src/engine/run';
import type { Theories } from '../../src/engine/types';

const build = loadBuild(), params = loadParams(), on = loadTheories(), grid = makeGrid();
const ASOF = '2026-12-19', START = '2026Q3';
const off: Theories = { ...on, theories: { ...on.theories, ratingLadder: { ...on.theories.ratingLadder, enabled: false } } };
const view = asOfView(build, ASOF);
const cond = buildConditions(view, grid, ASOF);
const state = (th: Theories) => { const s = initState(view, params, grid, START); s.theories = th; return s; };

describe('gradeOf', () => {
  it('steps down as debt grows against yearly cash flow', () => {
    expect([1, 3, 4.5, 5.5, 7].map(x => gradeOf(x, 0, params).grade)).toEqual(['A', 'BBB', 'BB', 'B', 'CCC']);
    expect(gradeOf(7, 0, params).lendable).toBe(true);
    expect(gradeOf(9, 0, params)).toEqual({ grade: 'CCC', lendable: false });
  });
  it('AI-only clouds start lower, but only their own debt can shut them out', () => {
    expect(gradeOf(3, 2, params)).toEqual({ grade: 'B', lendable: true });
    expect(gradeOf(7, 2, params)).toEqual({ grade: 'CCC', lendable: true });
  });
  it('no cash flow and some debt: worst grade, no lending; no debt: best grade', () => {
    expect(gradeOf(Infinity, 0, params)).toEqual({ grade: 'CCC', lendable: false });
    expect(gradeOf(0, 0, params).grade).toBe('A');
  });
});

describe('loan rates', () => {
  it('each lower grade pays more, and every grade moves with the market', () => {
    const at = (spread: number) => GRADES.map(g => loanRatePct(g, 4, spread, params));
    const calm = at(1.6), tense = at(3);
    for (let i = 1; i < calm.length; i++) expect(calm[i]).toBeGreaterThan(calm[i - 1]);
    calm.forEach((x, i) => expect(tense[i]).toBeGreaterThan(x));
    expect(loanRatePct('BBB', 4, 1.6, params)).toBeCloseTo(5.6); // the market's own Baa rate
  });
  it("CoreWeave's opening rate is inside its real 2026 loans (2.25 to 5.5 points over SOFR)", () => {
    const s = state(on), g = creditGrade(s, 'coreweave', params);
    const over = loanRatePct(g.grade, 0, cond.creditSpread.values[s.q], params);
    expect(over).toBeGreaterThan(2.25);
    expect(over).toBeLessThan(5.5);
  });
});

describe('grades at the start', () => {
  it("Oracle's whole business counts: investment grade, better than CoreWeave", () => {
    const s = state(on);
    expect(creditGrade(s, 'oracle', params).grade).toBe('BBB');
    expect(GRADES.indexOf(creditGrade(s, 'coreweave', params).grade)).toBeGreaterThan(GRADES.indexOf('BBB'));
  });
  it('big tech is in the top grade', () => {
    const s = state(on);
    for (const id of ['microsoft', 'alphabet', 'amazon', 'meta']) expect(creditGrade(s, id, params).grade, id).toBe('A');
  });
});

describe('decisions', () => {
  it('a dearer loan makes expanding less attractive against holding', () => {
    const s = state(on), ctx = debtCloudContext(s, cond, params, 'coreweave');
    const gain = (rate: number) => { const o = actionOptions({ ...ctx, loanRatePerQuarter: rate }, params, on); return o[0].utility - o[1].utility; };
    expect(gain(0.05)).toBeLessThan(gain(0.015));
  });
  it('switched off, the rate is the flat one and interest plays no part in the choice', () => {
    const s = state(off), ctx = debtCloudContext(s, cond, params, 'oracle');
    const flat = (cond.riskFree.values[s.q] + cond.creditSpread.values[s.q] + param(params, 'newLoanRateSpreadOverRiskFree')) / 400;
    expect(ctx.loanRatePerQuarter).toBeCloseTo(flat, 12);
    expect(actionOptions({ ...ctx, loanRatePerQuarter: 0.05 }, params, off)).toEqual(actionOptions(ctx, params, off));
  });
});

describe('whole run', () => {
  const a = runOnePath({ build, params, asOf: ASOF, start: START, theories: on });
  const b = runOnePath({ build, params, asOf: ASOF, start: START, theories: off });
  const last = grid.quarters.length - 1;
  it('debt-funded clouds end with less debt', () => {
    for (const id of ['oracle', 'coreweave', 'nebius']) expect(a.entities[id][last].debt, id).toBeLessThan(b.entities[id][last].debt);
  });
  it("Oracle's software cash reaches its books, and AI-only clouds get none", () => {
    const core = (id: string) => a.flows.filter(f => f.to === id && f.kind === 'core-business-cash').length;
    expect(core('oracle')).toBeGreaterThan(0);
    expect(core('coreweave')).toBe(0);
    expect(b.flows.some(f => f.to === 'oracle' && f.kind === 'core-business-cash')).toBe(false);
  });
  it('a firm shut out by lenders borrows nothing more that quarter, and says so if it fails', () => {
    for (const e of a.events.filter(x => x.kind === 'default')) expect(e.reason).toMatch(/stopped lending|Chose to default/);
    const firms = ['oracle', 'coreweave', 'nebius'];
    for (const id of firms) for (const q of a.grid.quarters) {
      const raised = a.events.some(e => e.entityId === id && e.quarter === q && e.kind === 'equity-raise');
      const drew = a.flows.some(f => f.to === id && f.quarter === q && f.kind === 'loan-draw' && !f.dealId);
      expect(raised && drew, `${id} ${q}`).toBe(false);
    }
  });
  it('the books balance', () => expect(a.invariantErrors).toEqual([]));
});

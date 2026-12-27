// Overbuild memory (demand-pull.ts) and panic that spreads (panic.ts), owner decision 2026-12-24.
import { describe, expect, it } from 'vitest';
import { gradeOf } from '../../src/engine/credit-rating';
import { justifiedCapex, noteDemand } from '../../src/engine/demand-pull';
import type { EngineState } from '../../src/engine/init';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { applyPanic, lendersCut, notePanic } from '../../src/engine/panic';
import { runOnePath, type Scenario } from '../../src/engine/run';
import type { Conditions, Theories } from '../../src/engine/types';

const params = loadParams(), on = loadTheories();
const without = (k: string): Theories => { const t = structuredClone(on) as any; t.theories[k].enabled = false; return t; };

describe('overbuild memory', () => {
  const quarters = ['2025Q1', '2025Q2', '2025Q3', '2025Q4', '2026Q1'];
  /** Demand grows 20% then stays flat; firms spend `spend` in each quarter after the base one. */
  const justified = (spend: number, th = on) => {
    const s = { q: 0, grid: { quarters }, memory: {}, theories: th } as unknown as EngineState;
    const c = { aiSpend: { firstHistory: '2025Q1' } } as unknown as Conditions;
    [100, 120, 120, 120, 120].forEach((need, i) => {
      if (i > 1) s.memory['aicapex:amazon'] = i === 2 ? 50 : spend;
      s.q = i; noteDemand(s, c, need, params);
      if (i === 1) justifiedCapex(s, 'amazon', 50);
    });
    return justifiedCapex(s, 'amazon', spend)!;
  };
  it('the more already built, the less is justified; without the memory it makes no difference', () => {
    expect(justified(100)).toBeLessThan(justified(50));
    expect(justified(50)).toBeLessThan(justified(10));
    expect(justified(100, without('overbuildMemory'))).toBeCloseTo(justified(10, without('overbuildMemory')));
  });
  it('never justifies negative spending', () => expect(justified(5000)).toBe(0));
});

describe('panic that spreads', () => {
  const state = (th = on) => ({ q: 1, memory: {}, theories: th, defaulted: { coreweave: true },
    ledger: { sheets: { oracle: { debt: [{ principal: 150e9 }] }, coreweave: { debt: [{ principal: 50e9 }] } } } }) as unknown as EngineState;
  const cond = () => ({ creditSpread: { values: [2, 2] }, equitySentiment: { values: [20, 20] } }) as unknown as Conditions;
  it('lenders cut by the share of their AI loans they lost, credit costs rise, and both fade', () => {
    const s = state(), c = cond();
    notePanic(s, [{ debt: 50e9, recovered: 10e9, stakes: 0 }], params);
    expect(lendersCut(s)).toBeCloseTo(40 / 200);
    applyPanic(s, c, params);
    expect(c.creditSpread.values[1]).toBeGreaterThan(2);
    expect(c.equitySentiment.values[1]).toBeGreaterThan(20);
    notePanic(s, [], params);
    expect(lendersCut(s)).toBeLessThan(0.2);
  });
  it('does nothing when off', () => {
    const s = state(without('panicSpreads')), c = cond();
    notePanic(s, [{ debt: 50e9, recovered: 0, stakes: 0 }], params);
    applyPanic(s, c, params);
    expect(lendersCut(s)).toBe(0);
    expect(c.creditSpread.values[1]).toBe(2);
  });
  it('a cut lowers the debt load lenders accept', () => {
    expect(gradeOf(7.5, 0, params).lendable).toBe(true);
    expect(gradeOf(7.5, 0, params, 0.2).lendable).toBe(false);
  });
});

describe('in the full model', () => {
  const build = loadBuild();
  const run = (th: Theories, scenario?: Scenario) => runOnePath({ build, params, asOf: '2026-12-19', start: '2026Q3', theories: th, ...(scenario ? { scenario } : {}) });
  const total = (r: ReturnType<typeof run>, y: string) => r.nvidia.filter(q => q.quarter.startsWith(y)).reduce((t, q) => t + q.revenue, 0);
  const slump: Scenario = { spendScale: { from: '2027Q3', factor: 0.25 } };
  it('a slump goes deeper with the overbuild memory, and the books balance', () => {
    const a = run(on, slump), b = run(without('overbuildMemory'), slump);
    expect(total(a, '2029')).toBeLessThan(0.8 * total(b, '2029'));
    expect(a.invariantErrors).toEqual([]);
  });
  it('until somebody fails panic changes nothing', () => {
    const a = run(on), b = run(without('panicSpreads'));
    const first = a.events.find(e => e.kind === 'default')?.quarter ?? '9999Q1';
    expect(first > '2029Q4').toBe(true);
    const before = (r: typeof a) => r.nvidia.filter(q => q.quarter <= first);
    expect(before(a)).toEqual(before(b));
  });
});

// AI-lab sales starting point (start-cases.ts, press-reported OpenAI quarters) and same-quarter contracted money (finance.ts), 2026-12-27.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { stepFinance } from '../../src/engine/layers/finance';
import { loadBuild, loadParams } from '../../src/engine/node-io';
import { startConditions } from '../../src/engine/start-cases';

const build = loadBuild(), params = loadParams(), grid = makeGrid(), asOf = '2026-12-19';
const view = asOfView(build, asOf);

describe('OpenAI press-reported quarters', () => {
  it('the 2025 quarters add up to the reported half-years', () => {
    const q = view.series('openai-revenue-quarterly-reported').map(p => p.value);
    expect(q).toHaveLength(7);
    expect(q[0] + q[1]).toBeCloseTo(4.3e9, -7);
    expect(q[2] + q[3]).toBeCloseTo(8.8e9, -7);
  });
});

describe('a lower and a higher start', () => {
  const cond = buildConditions(view, grid, asOf, { params }), last = grid.idx('2026Q3'), a = cond.aiSpend.values;
  it('low takes this quarter from the labs\' latest run-rates and fades growth from there', () => {
    const low = startConditions(cond, 'low', view, params, grid)!.aiSpend.values;
    expect(low[last]).toBe(a[last]);
    expect(low[last + 1]).toBeCloseTo(131e9 * (16.956 + 10 + 2.186 + 0.68) / (16.956 + 10), -3); // the estimated labs grow alike
    for (let i = last + 1; i < low.length; i++) expect(low[i]).toBeLessThan(a[i]);
  });
  it('high counts OpenAI sales through cloud partners in full, at the same growth', () => {
    const high = startConditions(cond, 'high', view, params, grid)!.aiSpend.values;
    expect(high[last]).toBeCloseTo((16.956e9 + 10e9 * 70 / 50 + 2.186e9 + 0.68e9) * 4, -3);
    expect(high.at(-1)! / high[last]).toBeCloseTo(a.at(-1)! / a[last], 9);
  });
  it('is absent before the run-rates were known', () => {
    const early = asOfView(build, '2026-11-26'), c = buildConditions(early, grid, '2026-11-26', { params });
    expect(startConditions(c, 'low', early, params, grid)).toBeUndefined();
  });
});

describe('contracted money due the same quarter', () => {
  const step = (payer: string, payerCash?: number) => {
    const s = initState(view, params, grid, '2026Q3');
    s.ledger.sheets.coreweave.cash = 0;
    if (payerCash !== undefined) s.ledger.sheets[payer].cash = payerCash;
    s.obligations = s.obligations.filter(o => o.payee !== 'coreweave' && o.payer !== payer);
    s.obligations.push({ quarter: '2026Q3', payer, payee: 'coreweave', amountUsd: 20e9, kind: 'compute-rent', dealId: 'test', label: 'Test rent' } as never);
    return stepFinance(s, [], params, { creditSpread: 1, riskFree: 4, gpuResale: 0.5 }).events.filter(e => e.entityId === 'coreweave' && e.kind === 'loan-draw');
  };
  it('pays a firm\'s bills, so it neither borrows nor fails', () => expect(step('openai', 30e9)).toEqual([]));
  it('does not count when the payer cannot cover it', () => expect(step('openai', 0)).toHaveLength(1));
});

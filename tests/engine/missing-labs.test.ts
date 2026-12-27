// Gemini and Grok as sellers of AI, and steady lab shares (owner decision 2026-12-27).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { initState } from '../../src/engine/init';
import { withGemini } from '../../src/engine/lab-share-cases';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), grid = makeGrid(), asOf = '2026-12-19';
const run = runOnePath({ build, params, asOf, start: '2026Q3', theories: loadTheories() });
const LABS = ['anthropic', 'openai', 'gemini', 'spacex'];
const spend = (q: string, to: string) => run.flows.filter(f => f.quarter === q && f.kind === 'customer-spend' && f.to === to).reduce((t, f) => t + f.amountUsd, 0);
const share = (q: string, lab: string) => spend(q, lab) / LABS.reduce((t, l) => t + spend(q, l), 0);

describe('Gemini and Grok', () => {
  it('count in past quarters too, so adding them is not read as growth', () => {
    const c = buildConditions(asOfView(build, asOf), grid, asOf, { params }).aiSpend.values;
    const i = grid.idx('2026Q3'), g = c[i] / c[i - 1] - 1;
    expect(c[i]).toBeCloseTo(4 * (16.956 + 10 + 2.186 + 0.68) * 1e9, -7);
    expect(g).toBeLessThan((16.956 + 10) / (11.555 + 6.7) - 1 + 0.01);
  });
  it('are unknown before their figures were public: no look-ahead', () => {
    const early = initState(asOfView(build, '2026-10-30'), params, grid, '2026Q3');
    expect(early.active.gemini).toBe(false);
    expect(early.market.labShares.gemini).toBeUndefined();
    expect(early.market.labShares.spacex).toBe(0);
  });
  it('every lab keeps its share', () => {
    for (const l of LABS) expect(share('2030Q4', l)).toBeCloseTo(share('2026Q4', l), 6);
    expect(share('2030Q4', 'gemini')).toBeCloseTo(0.073, 2);
  });
  it('run on their own data centres: Gemini rents only from Google, Grok from no cloud', () => {
    const rent = run.flows.filter(f => f.quarter >= run.start && f.kind === 'compute-rent');
    expect(new Set(rent.filter(f => f.from === 'gemini').map(f => f.to))).toEqual(new Set(['alphabet']));
    expect(run.flows.some(f => f.from === 'spacex' && f.label === 'Runs own data centres')).toBe(true);
    expect(rent.filter(f => f.from === 'spacex' && !f.dealId)).toEqual([]);
    expect(run.invariantErrors).toEqual([]);
  });
  it('SpaceX does not fail on Grok sales alone', () => expect(run.events.filter(e => e.kind === 'default').map(e => e.entityId)).not.toContain('spacex'));
  it('a different Gemini estimate scales every quarter', () => {
    const pts = (b: typeof build) => b.series.find(s => s.id === 'gemini-revenue-quarterly-estimate')!.points.map(p => p.value);
    expect(pts(withGemini(build, 1.2e9)).at(-1)).toBeCloseTo(1.2e9, -3);
    expect(pts(withGemini(build, 1.2e9))[0] / pts(build)[0]).toBeCloseTo(1.2 / 2.186, 6);
  });
});

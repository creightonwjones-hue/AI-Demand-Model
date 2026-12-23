import { describe, expect, it } from 'vitest';
import { usedMarket } from '../../src/engine/bust';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath, type Scenario } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), theories = loadTheories();
const without = (...ks: string[]) => { const t = structuredClone(theories) as any; for (const k of ks) t.theories[k].enabled = false; return t; };
const run = (scenario?: Scenario, th = theories) =>
  runOnePath({ build, params, asOf: '2026-12-19', start: '2026Q3', theories: th, ...(scenario ? { scenario } : {}) });
type R = ReturnType<typeof run>;
const nv = (r: R, y: string) => r.nvidia.filter(q => q.quarter.startsWith(y)).reduce((t, q) => t + q.revenue, 0);
const fails = (r: R) => r.events.filter(e => e.kind === 'default').map(e => e.entityId);

const slump = run({ spendScale: { from: '2027Q3', factor: 0.1 } });
const slumpOff = run({ spendScale: { from: '2027Q3', factor: 0.1 } }, without('fireSale', 'labFailure'));
const anth = run({ labFailure: { lab: 'anthropic', quarter: '2027Q3' } });
const anthOff = run({ labFailure: { lab: 'anthropic', quarter: '2027Q3' } }, without('fireSale', 'labFailure'));

describe('used-chip market', () => {
  it('prices fall with the volume on sale and with fewer buyers', () => {
    expect(usedMarket(0, 100).factor).toBe(1);
    expect(usedMarket(25, 100).factor).toBeCloseTo(0.8);
    expect(usedMarket(100, 100).factor).toBeLessThan(usedMarket(25, 100).factor);
    expect(usedMarket(25, 50).factor).toBeLessThan(usedMarket(25, 100).factor);
  });
  it("resells a failed cloud's GPUs instead of losing them, and buyers pay", () => {
    expect(fails(slump)).toContain('coreweave');
    const sales = slump.flows.filter(f => f.kind === 'gpu-sale' && f.to === 'private-credit-other');
    expect(sales.length).toBeGreaterThan(0);
    expect(sales.every(f => f.amountUsd > 0 && f.from !== 'coreweave')).toBe(true);
    expect(slumpOff.flows.some(f => f.kind === 'gpu-sale' && f.to === 'private-credit-other')).toBe(false);
  });
});

describe('lab failure', () => {
  it('a lab runs out of lenders in a deep slump only when the theory is on; nobody fails in the baseline', () => {
    expect(fails(slump)).toContain('openai');
    expect(fails(slumpOff)).not.toContain('openai');
    expect(fails(run())).toEqual([]);
  });
  it('backers write off their stakes: a loss, with no cash paid', () => {
    const hit = anth.events.filter(e => e.kind === 'write-down').map(e => e.entityId).sort();
    expect(hit).toEqual(['amazon', 'nvidia']);
    const i = anth.grid.quarters.indexOf('2027Q3');
    expect(anthOff.entities.amazon[i].netIncome - anth.entities.amazon[i].netIncome).toBeCloseTo(13e9, -7);
  });
  it('the failed lab earns, rents and raises nothing afterwards; its customers move', () => {
    const after = anth.flows.filter(f => f.quarter > '2027Q3' && (f.from === 'anthropic' || f.to === 'anthropic'));
    expect(after.filter(f => ['customer-spend', 'compute-rent', 'equity'].includes(f.kind))).toEqual([]);
    const i = anth.grid.quarters.indexOf('2027Q4');
    expect(anth.entities.openai[i].revenue).toBeGreaterThan(anthOff.entities.openai[i].revenue);
  });
  it('failures never raise NVIDIA revenue, and the books balance', () => {
    for (const y of ['2028', '2029', '2030']) {
      expect(nv(slump, y)).toBeLessThan(nv(slumpOff, y));
      expect(nv(anth, y)).toBeLessThan(nv(anthOff, y));
    }
    for (const r of [slump, anth]) expect(r.invariantErrors).toEqual([]);
  });
  it('survives every modelled lab failing', () => {
    const r = run({ spendScale: { from: '2027Q3', factor: 0.1 }, labFailure: { lab: 'anthropic', quarter: '2027Q3' } });
    expect(r.invariantErrors).toEqual([]);
    expect(r.nvidia.every(q => Number.isFinite(q.revenue))).toBe(true);
  });
});

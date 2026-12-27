import { describe, expect, it } from 'vitest';
import { usedMarket } from '../../src/engine/bust';
import { caseParams } from '../../src/engine/demand-cases';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath, type Scenario } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), theories = loadTheories();
const without = (...ks: string[]) => { const t = structuredClone(theories) as any; for (const k of ks) t.theories[k].enabled = false; return t; };
const run = (scenario?: Scenario, th = theories) =>
  runOnePath({ build, params, asOf: '2026-12-19', start: '2026Q3', theories: th, ...(scenario ? { scenario } : {}) });
type R = ReturnType<typeof run>;
const nv = (r: R, y: string) => r.nvidia.filter(q => q.quarter.startsWith(y)).reduce((t, q) => t + q.revenue, 0);
const fails = (r: R) => r.events.filter(e => e.kind === 'default').map(e => e.entityId);

// 2% of normal spending. At 5% OpenAI used to fail; with the Oracle contract scheduled it walks away from its contracts a quarter after the
// slump starts, and its much smaller bills let it survive.
const slump = run({ spendScale: { from: '2027Q3', factor: 0.02 } });
const slumpOff = run({ spendScale: { from: '2027Q3', factor: 0.02 } }, without('fireSale', 'labFailure'));
const anth = run({ labFailure: { lab: 'anthropic', quarter: '2027Q3', ending: 'closes' } });
const anthOff = run({ labFailure: { lab: 'anthropic', quarter: '2027Q3', ending: 'closes' } }, without('fireSale', 'labFailure'));

describe('used-chip market', () => {
  it('prices fall with the volume on sale and with fewer buyers', () => {
    expect(usedMarket(0, 100).factor).toBe(1);
    expect(usedMarket(25, 100).factor).toBeCloseTo(0.8);
    expect(usedMarket(100, 100).factor).toBeLessThan(usedMarket(25, 100).factor);
    expect(usedMarket(25, 50).factor).toBeLessThan(usedMarket(25, 100).factor);
  });
  it("resells a failed cloud's GPUs instead of losing them, and buyers pay", () => {
    // CoreWeave's contracted rent from Meta carries it through the slump run, so its failure is taken from the medium demand case.
    const medium = (th = theories) => runOnePath({ build, params: caseParams(params, 'medium'), asOf: '2026-12-19', start: '2026Q3', theories: th });
    const on = medium(), off = medium(without('fireSale', 'labFailure'));
    const failed = (r: R) => r.events.find(e => e.kind === 'default' && e.entityId === 'coreweave')!.quarter;
    const resold = (r: R) => r.flows.filter(f => f.kind === 'gpu-sale' && f.to === 'private-credit-other' && f.quarter > failed(r));
    const sales = resold(on);
    expect(sales.length).toBeGreaterThan(0);
    expect(sales.every(f => f.amountUsd > 0 && f.from !== 'coreweave')).toBe(true);
    expect(resold(off)).toEqual([]);
  });
});

describe('lab failure', () => {
  it('a lab runs out of lenders in a deep slump only when the theory is on; no lab fails in the baseline', () => {
    expect(fails(slump)).toContain('openai');
    expect(fails(slumpOff)).not.toContain('openai');
    expect(fails(run()).filter(x => ['openai', 'anthropic'].includes(x))).toEqual([]);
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
      expect(nv(slump, y)).toBeLessThanOrEqual(nv(slumpOff, y)); // buying is already at its floor when OpenAI fails late in 2029
      expect(nv(anth, y)).toBeLessThan(nv(anthOff, y));
    }
    for (const r of [slump, anth]) expect(r.invariantErrors).toEqual([]);
  });
  it('survives every modelled lab failing', () => {
    const r = run({ spendScale: { from: '2027Q3', factor: 0.02 }, labFailure: { lab: 'anthropic', quarter: '2027Q3', ending: 'closes' } });
    expect(r.invariantErrors).toEqual([]);
    expect(r.nvidia.every(q => Number.isFinite(q.revenue))).toBe(true);
  });
});

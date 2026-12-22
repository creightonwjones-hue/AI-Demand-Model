// NVIDIA's starting buyer mix comes from its reported sales (owner decision 2026-12-21): the share sets the first
// simulated quarter only; growth stays the model's own.
import { describe, expect, it } from 'vitest';
import { asOfView, type BuildData } from '../../src/engine/asof';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { NVIDIA_HYPERSCALE, openingBuyerMix, OTHER_ACIE_BUYER, REPORTED_HYPERSCALE, REPORTED_ACIE } from '../../src/engine/layers/chips';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild(), params = loadParams(), theories = loadTheories(), grid = makeGrid();
const ASOF = '2026-12-19', START = '2026Q3';
const run = (b: BuildData) => runOnePath({ build: b, params, asOf: ASOF, start: START, theories });
const i0 = grid.idx(START);
const fact = (seg: string) => asOfView(build, ASOF).fact('nvidia', 'segmentRevenue', START, seg)!.value;
const withoutSplit: BuildData = { ...build, facts: build.facts.filter(f => f.segment !== REPORTED_HYPERSCALE && f.segment !== REPORTED_ACIE) };

describe('openingBuyerMix', () => {
  it('scales hyperscalers down and adds the missing buyers, keeping the total', () => {
    const m = openingBuyerMix(0.6, 80, 20); // reported 60% of 100
    expect(m.hyperscaleScale).toBeCloseTo(0.75);
    expect(m.otherUsd).toBeCloseTo(20);
  });
  it('changes nothing when the modelled hyperscale share is already at or below the reported one', () =>
    expect(openingBuyerMix(0.6, 50, 50)).toEqual({ hyperscaleScale: 1, otherUsd: 0 }));
  it('changes nothing with no hyperscale demand', () => expect(openingBuyerMix(0.6, 0, 50)).toEqual({ hyperscaleScale: 1, otherUsd: 0 }));
});

describe('starting buyer mix', () => {
  const a = run(build), b = run(withoutSplit);
  it('first simulated quarter has the reported Hyperscale share', () => {
    const n = a.nvidia[i0], H = fact(REPORTED_HYPERSCALE), A = fact(REPORTED_ACIE);
    expect(n.hyperscale / (n.hyperscale + n.aiCloudsEnterprise)).toBeCloseTo(H / (H + A), 6);
  });
  it('sets the mix, not the size: the first quarter Data Center total and capex are unchanged', () => {
    expect(a.nvidia[i0].dataCenter / b.nvidia[i0].dataCenter).toBeCloseTo(1, 6);
    for (const c of ['microsoft', 'alphabet', 'amazon', 'meta', 'oracle'])
      expect(a.entities[c][i0].capex / b.entities[c][i0].capex, c).toBeCloseTo(1, 6);
  });
  it('the level of reported sales is never used, only the share', () => {
    const doubled: BuildData = { ...build, facts: build.facts.map(f => (f.segment === REPORTED_HYPERSCALE || f.segment === REPORTED_ACIE ? { ...f, value: f.value * 2 } : f)) };
    expect(run(doubled).nvidia.slice(i0)).toEqual(a.nvidia.slice(i0));
  });
  it('the added buyers bring no growth of their own: a fixed ratio of the modelled buyers\' orders', () => {
    // NVIDIA-linked customers first in line would shift the ratio when supply is short, so that preference is off here.
    const even = runOnePath({ build, params: { ...params, relationshipWeight: { ...params.relationshipWeight, value: 0 } }, asOf: ASOF, start: START, theories });
    const ratio = (i: number) => {
      const paid = even.flows.filter(f => f.quarter === grid.quarters[i] && f.to === 'nvidia' && f.kind === 'chip-purchase');
      const other = paid.filter(f => f.from === OTHER_ACIE_BUYER).reduce((t, f) => t + f.amountUsd, 0);
      return other / (paid.reduce((t, f) => t + f.amountUsd, 0) - other);
    };
    expect(ratio(i0)).toBeGreaterThan(0);
    for (const k of [1, 2, 3, 4, 5]) expect(ratio(i0 + k), grid.quarters[i0 + k]).toBeCloseTo(ratio(i0), 6);
    expect(a.invariantErrors).toEqual([]);
  });
  it('hyperscalers open with their reported share of the chip fleet', () => {
    const s = initState(asOfView(build, ASOF), params, grid, START);
    seedCloudVintages(s, CLOUDS);
    const cost = (ids: readonly string[]) => ids.reduce((t, c) => t + s.ledger.sheets[c].chipVintages.reduce((x, v) => x + v.costUsd, 0), 0);
    const fleet = s.market.installedGpus.reduce((t, v) => t + v.costUsd, 0);
    expect(cost(NVIDIA_HYPERSCALE) / fleet).toBeCloseTo(60.136 / 107.61, 6);
    expect(cost([...CLOUDS, OTHER_ACIE_BUYER])).toBeCloseTo(fleet, -3);
    expect(cost([OTHER_ACIE_BUYER])).toBeGreaterThan(0);
  });
  it('history quarters show the reported split', () => {
    const n = a.nvidia[grid.idx('2026Q2')];
    expect(n.hyperscale).toBe(48.71e9);
    expect(n.aiCloudsEnterprise).toBe(40.313e9);
  });
  it('no look-ahead: before the split was published there is no reported share', () => {
    expect(initState(asOfView(build, '2026-05-01'), params, grid, '2026Q2').memory['nv:hyperscaleShare']).toBeUndefined();
    expect(initState(asOfView(build, ASOF), params, grid, START).memory['nv:hyperscaleShare']).toBeCloseTo(60.136 / 107.61, 6);
  });
});

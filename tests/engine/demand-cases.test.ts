// Three demand cases (demand-cases.ts, 2026-12-26).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demandCasesHtml } from '../../src/app/nvidia-card';
import { decodeState, encodeState } from '../../src/app/url-state';
import { caseParams, DEMAND_CASES } from '../../src/engine/demand-cases';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';
import type { EngineBaseline } from '../../src/engine/types';

const baseline = JSON.parse(readFileSync('data/build/engine-baseline.json', 'utf8')) as EngineBaseline;
const cases = baseline.comparisons.demandCases!, params = loadParams();
const fy = (id: string, y: number) => cases.find(c => c.id === id)!.nvidiaFy.find(x => x.fy === y)!.usd;

describe('demand cases', () => {
  it('the slow case is the baseline itself', () => {
    expect(caseParams(params, 'slow')).toEqual(params);
    const y2030 = baseline.nvidia.filter(q => q.quarter.startsWith('2030')).reduce((t, q) => t + q.revenue, 0);
    expect(fy('slow', 2031)).toBeCloseTo(y2030, -3);
  });
  it('faster fading means less demand and less NVIDIA revenue in every later year', () => {
    expect(cases.map(c => c.id)).toEqual(['slow', 'medium', 'fast']);
    expect(cases[0].aiSpendAtEnd).toBeGreaterThan(cases[1].aiSpendAtEnd);
    expect(cases[1].aiSpendAtEnd).toBeGreaterThan(cases[2].aiSpendAtEnd);
    for (const y of [2028, 2029, 2030, 2031]) { expect(fy('slow', y)).toBeGreaterThan(fy('medium', y)); expect(fy('medium', y)).toBeGreaterThan(fy('fast', y)); }
  });
  it('the saved figures match a fresh run', () => {
    const r = runOnePath({ build: loadBuild(), params: caseParams(params, 'fast'), asOf: baseline.asOf, start: baseline.start, theories: loadTheories() });
    expect(r.invariantErrors).toEqual([]);
    expect(r.nvidia.filter(q => q.quarter.startsWith('2030')).reduce((t, q) => t + q.revenue, 0)).toBeCloseTo(fy('fast', 2031), -6);
  });
  it('leaves the shared settings untouched', () => {
    const before = JSON.stringify(params);
    for (const c of DEMAND_CASES) caseParams(params, c.id);
    expect(JSON.stringify(params)).toBe(before);
  });
  it('the card marks the chosen case and hides baseline figures once conditions were changed', () => {
    const html = demandCasesHtml(baseline.comparisons, 2031, 'fast');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain('data-case="fast" aria-pressed="true"');
    expect(html).toContain('<b>');
    expect(demandCasesHtml(baseline.comparisons, 2031, 'fast', true)).not.toContain('<b>');
  });
  it('a link keeps the case and drops an unknown one with a note', () => {
    const start = { start: '2026Q3' as const }, s = { overrides: {}, quarter: '2028Q1' as const };
    expect(decodeState(encodeState({ ...s, demandCase: 'medium' }), start).state.demandCase).toBe('medium');
    const bad = decodeState(encodeState({ ...s, demandCase: 'x' as never }), start);
    expect(bad.state.demandCase).toBeUndefined();
    expect(bad.note).toBeTruthy();
  });
});

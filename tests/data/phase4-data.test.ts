import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadManualSeries } from '../../src/data/series';
import { loadBuild } from '../../src/engine/node-io';

const FILES = ['deal-realisation', 'export-policy-events', 'policy-drivers', 'lab-quality', 'lab-prices', 'ai-vendor-share',
  'compute-per-task', 'construction-delays'];
const load = (f: string) => loadManualSeries(readFileSync(`data/manual/${f}.csv`, 'utf8'));
const LADDER = [0, 0.25, 0.5, 0.75, 1];

describe('phase 4 data files', () => {
  it.each(FILES)('%s parses, and every point has a source URL and is never dated after it was known', f => {
    const series = load(f);
    expect(series.length).toBeGreaterThan(0);
    for (const s of series) for (const p of s.points) {
      expect(p.source?.url).toMatch(/^https:\/\//);
      expect(p.asKnownAt >= p.date).toBe(true);
    }
  });

  it('export-policy events are date-ordered with regime codes on the ladder', () => {
    const s = load('export-policy-events').find(x => x.id === 'export-regime-history')!;
    expect(s.points.length).toBeGreaterThanOrEqual(6);
    expect(s.points.map(p => p.date)).toEqual([...s.points.map(p => p.date)].sort());
    expect(s.points.every(p => LADDER.includes(p.value))).toBe(true);
  });

  it('has at least 6 realisation cases including the NVIDIA–OpenAI letter and the Ohio backstop', () => {
    const points = load('deal-realisation').filter(s => s.id.startsWith('realisation-')).flatMap(s => s.points);
    expect(points.length).toBeGreaterThanOrEqual(6);
    const titles = points.map(p => p.source?.title ?? '').join('\n');
    expect(titles).toMatch(/NVIDIA.OpenAI letter/);
    expect(titles).toMatch(/Ohio/);
    const loi = points.find(p => /NVIDIA.OpenAI letter/.test(p.source?.title ?? ''))!;
    expect(loi.value).toBeCloseTo(0.3, 6);
    expect(loi.asKnownAt >= '2026-02-01').toBe(true); // the $30B outcome was not known when the letter was signed
  });

  it('every realisation ratio is a finite, non-negative number', () => {
    const points = load('deal-realisation').flatMap(s => s.points);
    expect(points.every(p => Number.isFinite(p.value) && p.value >= 0)).toBe(true);
  });
});

describe('phase 4 data in the build', () => {
  const build = loadBuild();
  const ids = new Set(build.series.map(s => s.id));
  it('includes the new series', () => {
    for (const id of ['export-regime-history', 'policy-ai-gap', 'lab-quality-openai', 'lab-quality-anthropic', 'lab-quality-open',
      'lab-price-openai', 'lab-price-anthropic', 'vendor-share-openai', 'vendor-share-anthropic', 'compute-per-task-frontier',
      'compute-per-task-open', 'realisation-equity', 'construction-delay-cases'])
      expect(ids.has(id), id).toBe(true);
  });
  it('has public float and book equity facts for NVIDIA and the hyperscalers', () => {
    for (const e of ['nvidia', 'microsoft', 'alphabet', 'amazon', 'meta', 'oracle']) {
      expect(build.facts.some(f => f.entityId === e && f.metric === 'bookEquity'), `${e} bookEquity`).toBe(true);
      expect(build.facts.some(f => f.entityId === e && f.metric === 'publicFloat'), `${e} publicFloat`).toBe(true);
    }
  });
});

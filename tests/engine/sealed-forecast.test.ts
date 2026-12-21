// Sealed forecast (validation report 2026-12-21, recommendation 1): written once before 2026Q4 results, never edited.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { weightedQuantile } from '../../scripts/engine/seal-forecast';

const DIR = 'forecasts/';
const seal = JSON.parse(readFileSync(`${DIR}2026-12-21-sealed.sha256.json`, 'utf8'));
const text = readFileSync(`${DIR}2026-12-21-sealed.json`, 'utf8');
const f = JSON.parse(text);

describe('sealed forecast 2026-12-21', () => {
  it('is unchanged since sealing', () => expect(createHash('sha256').update(text).digest('hex')).toBe(seal.sha256));
  it('covers the three scored series for 2026Q4–2027Q4 with ordered quantiles', () => {
    for (const t of ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex']) {
      expect(f.series[t].map((r: { quarter: string }) => r.quarter)).toEqual(['2026Q4', '2027Q1', '2027Q2', '2027Q3', '2027Q4']);
      for (const r of f.series[t]) expect(r.q10 <= r.q50 && r.q50 <= r.q90 && r.point > 0).toBe(true);
    }
    expect(f.scoring.rules.length).toBeGreaterThan(0);
  });
  it('weighted quantile', () => {
    expect(weightedQuantile([3, 1, 2], [1, 1, 1], 0.5)).toBe(2);
    expect(weightedQuantile([1, 2], [0.9, 0.1], 0.5)).toBe(1);
  });
});

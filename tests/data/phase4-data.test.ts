import { describe, expect, it } from 'vitest';
import { loadBuild } from '../../src/engine/node-io';

// The data-file checks (parse, sources, ladder, realisation cases) are in python/tests/test_data_files.py (Step P).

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

import { describe, it, expect } from 'vitest';
import { loadEntities } from '../src/data/load-entities';

describe('entity registry', () => {
  it('loads a valid registry', () => {
    const e = loadEntities();
    expect(new Set(e.map(x => x.id)).size).toBe(e.length);
    expect(e.find(x => x.id === 'nvidia')).toMatchObject({ layer: 'chips', ticker: 'NVDA', cik: '0001045810', xbrl: true });
    expect(e.find(x => x.id === 'tsmc')).toMatchObject({ xbrl: false, currency: 'TWD' });
    expect(e.filter(x => x.group === 'debt-funded').map(x => x.id).sort())
      .toEqual(['applied-digital', 'coreweave', 'iren', 'lambda', 'nebius', 'oracle']);
    expect(e.filter(x => x.xbrl).map(x => x.id).sort()).toEqual(
      ['amazon', 'amd', 'alphabet', 'applied-digital', 'broadcom', 'coreweave', 'intel', 'iren', 'marvell', 'meta', 'micron',
        'microsoft', 'nvidia', 'oracle', 'qualcomm'].sort());
  });
  it('has the phase 4 companies with layer and kind', () => {
    const e = new Map(loadEntities().map(x => [x.id, x]));
    expect(e.get('iren')).toMatchObject({ layer: 'cloud', kind: 'public-company', ticker: 'IREN' });
    expect(e.get('applied-digital')).toMatchObject({ layer: 'cloud', kind: 'public-company', ticker: 'APLD' });
    expect(e.get('qualcomm')).toMatchObject({ layer: 'chips', kind: 'public-company', ticker: 'QCOM' });
    for (const id of ['cursor', 'cognition', 'replit', 'lovable', 'perplexity', 'cohere'])
      expect(e.get(id), id).toMatchObject({ layer: 'labs', kind: 'private-company', group: 'ai-apps' });
    expect(e.get('large-enterprises')).toMatchObject({ layer: 'money', kind: 'aggregate' });
    for (const id of ['family-offices', 'endowments-foundations', 'pension-funds', 'sovereign-wealth-funds'])
      expect(e.get(id), id).toMatchObject({ layer: 'money', kind: 'aggregate' });
  });
  it('throws on duplicate ids', () => {
    expect(() => loadEntities('tests/fixtures/entities-duplicate.json')).toThrow(/duplicate/i);
  });
});

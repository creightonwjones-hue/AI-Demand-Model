// Step A Task 1: the site database (data/manual/sites.csv).
import { describe, expect, it } from 'vitest';
import { loadSites } from '../../src/data/sites';

export const SITES_HEADER = 'site_id,owner,region,mw,connection,expected_energised,energised_mw,as_known_at,source_url,source_title,retrieved,status';
const csv = SITES_HEADER + '\n'
  + 'abilene-1,oracle,ERCOT,1200,firm,2026-06-30,200,2025-03-01,https://x.example,t,2026-12-01,secondary\n'
  + 'abilene-1,oracle,ERCOT,1200,firm,2026-06-30,900,2026-09-01,https://x.example,t,2026-12-01,secondary';

describe('loadSites', () => {
  it('keeps every version row and rejects bad rows naming the problem', () => {
    const rows = loadSites(csv, new Set(['oracle']), new Set(['ERCOT']));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ siteId: 'abilene-1', owner: 'oracle', region: 'ERCOT', mw: 1200, connection: 'firm',
      expectedEnergised: '2026-06-30', energisedMw: 900, asKnownAt: '2026-09-01', status: 'secondary' });
    expect(() => loadSites(csv.replace(',900,', ',1300,'), new Set(['oracle']), new Set(['ERCOT']))).toThrow(/energised_mw/);
    expect(() => loadSites(csv, new Set(['oracle']), new Set(['PJM']))).toThrow(/region/);
    expect(() => loadSites(csv, new Set(['nobody']), new Set(['ERCOT']))).toThrow(/owner/);
    expect(() => loadSites(csv.replace('2026-06-30', '2026-6-30'), new Set(['oracle']), new Set(['ERCOT']))).toThrow(/date/);
    expect(loadSites(csv.replace(',2026-06-30,200,', ',,200,'), new Set(['oracle']), new Set(['ERCOT']))[0].expectedEnergised).toBeUndefined();
  });
});

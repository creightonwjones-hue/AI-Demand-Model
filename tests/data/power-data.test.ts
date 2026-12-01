// Step A Task 2: the power data the engine needs, every row sourced (docs/data/power-data.md).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { loadBuild } from '../../src/engine/node-io';

const build = loadBuild();
const v = asOfView(build, latestBuildDate(build));

describe('power data', () => {
  it('has CoreWeave active and contracted power from its filings', () => {
    expect(v.series('power-contracted-coreweave').length).toBeGreaterThanOrEqual(5);
    expect(v.series('power-active-coreweave').length).toBeGreaterThanOrEqual(7);
    const active = v.series('power-active-coreweave');
    expect(active[active.length - 1].value).toBe(1700);
  });
  it('has NERC adequacy margins and peak demand for every US region, 2026–2035', () => {
    for (const r of ['PJM', 'ERCOT', 'MISO', 'SERC-C', 'SERC-E', 'SERC-SE', 'SPP', 'NPCC-NY', 'WECC-SW', 'WECC-NW', 'WECC-CA'])
      for (const y of [2026, 2030, 2035]) {
        expect(v.series(`adequacy-margin-${r}-${y}`)).toHaveLength(1);
        expect(v.series(`peak-demand-${r}-${y}`)[0].value).toBeGreaterThan(1000);
      }
    expect(v.series('adequacy-margin-PJM-2030')[0].value).toBeCloseTo(13.9 - 26.3, 6); // LTRA p. 89
  });
  it('has the upgrade-needed connection time and at least ten sourced sites', () => {
    expect(v.series('interconnection-duration-us').length).toBeGreaterThan(0);
    expect(v.sites.length).toBeGreaterThanOrEqual(10);
    expect(v.sites.every(s => s.sourceUrl.startsWith('http'))).toBe(true);
    expect(v.sites.find(s => s.siteId === 'coreweave-portfolio')).toMatchObject({ mw: 4600, energisedMw: 1700 });
  });
});

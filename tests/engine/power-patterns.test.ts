// Step A Task 9: pattern checks for the power model against what filings show (the 2023–2026 backtest has no
// power stress, so these — not the gate — set the power parameters).
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { buildConditions } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild();
const params = loadParams();
const asOf = latestBuildDate(build);
const view = asOfView(build, asOf);
const cond = buildConditions(view, makeGrid(), asOf);
const shipped = loadTheories();
// The stranding check is about the power layer, so it runs the capex race without the restraint theories (whose
// weights are tuned in restraint Task 9): with them on at untuned weights the firms buy too few chips to strand any.
const noRestraint = { ...shipped, theories: { ...shipped.theories,
  realOptions: { ...shipped.theories.realOptions, enabled: false }, caughtOut: { ...shipped.theories.caughtOut, enabled: false } } };
const point = (id: string, date: string) => view.series(id).find(p => p.date === date)!.value;

describe('power pattern checks', () => {
  it("CoreWeave's energised ÷ contracted power at the forecast start matches its filings within 10 points", () => {
    const r = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: shipped });
    const first = r.power!.coreweave[0];
    const data = point('power-active-coreweave', '2026-09-30') / point('power-contracted-coreweave', '2026-09-30');
    expect(Math.abs(first.energisedMw / first.contractedMw - data)).toBeLessThan(0.10);
  });
  it("the base connection delay matches CoreWeave's contracted-to-active ramp (Q3 2025 → Q3 2026) within 2 quarters", () => {
    const gap = point('power-contracted-coreweave', '2025-09-30') - point('power-active-coreweave', '2025-09-30');
    const perQuarter = (point('power-active-coreweave', '2026-09-30') - point('power-active-coreweave', '2025-09-30')) / 4;
    const implied = gap / perQuarter; // quarters to energise the contracted backlog at the observed pace
    expect(Math.abs(param(params, 'defaultConnectionDelayQuarters') - implied)).toBeLessThanOrEqual(2);
  });
  // localBans is off here: it limits how many chips are bought at all, which hides the stranding this test is about.
  const noBans = { ...noRestraint, theories: { ...noRestraint.theories, localBans: { ...shipped.theories.localBans, enabled: false } } };
  it('without grid-upgrade waits nothing is stranded: stranding comes only from power', () => {
    const noUpgrades = { ...build, series: build.series.filter(s => s.id !== 'interconnection-duration-us') };
    const r = runOnePath({ build: noUpgrades, params, asOf, start: '2026Q3', conditions: cond, theories: noBans });
    expect(Object.values(r.power!).flat().every(x => x.strandedUnits < 1)).toBe(true);
    const withUpgrades = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: noBans });
    expect(Object.values(withUpgrades.power!).flat().some(x => x.strandedUnits > 1000)).toBe(true);
  });
});

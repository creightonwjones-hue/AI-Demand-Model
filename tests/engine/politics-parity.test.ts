// Politics Task 7, Review Focus 5: with every politics theory and the party lean off, no recorded policy and no local
// risk, the politics machinery changes nothing — capex per firm per quarter equals a run whose build has no politics.
import { describe, expect, it } from 'vitest';
import type { BuildData } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { HYPERSCALERS } from '../../src/engine/players/hyperscalers';
import { runOnePath } from '../../src/engine/run';

const build = loadBuild();
const asOf = latestBuildDate(build);
const POLITICS = ['voterPressure', 'interestGroups', 'stateCompetition', 'policyDiffusion', 'vetoPlayers'];

describe('politics parity', () => {
  it('with all politics theories off, no recorded policy and local risk zero, the baseline equals the restraint-only baseline', () => {
    const th = loadTheories();
    const off = { ...th, theories: { ...th.theories, ...Object.fromEntries(POLITICS.map(k => [k, { ...th.theories[k], enabled: false }])) } };
    const p0 = loadParams();
    const params = { ...p0, politicsPartyLean: { ...p0.politicsPartyLean, value: 0 } };
    const e = build.estimates!;
    const neutral: BuildData = { ...build,
      politics: { ...build.politics!, rows: build.politics!.rows.filter(r => r.kind !== 'policy') },
      estimates: { ...e, politics: Object.fromEntries(Object.entries(e.politics).map(([d, v]) => [d, { ...v,
        localRisk: { ...v.localRisk, blockPerQuarter: 0, delayPerQuarter: 0 } }])) } };
    const { politics: _drop, ...bare } = build;
    const a = runOnePath({ build: neutral, params, asOf, start: '2026Q3', theories: off });
    const b = runOnePath({ build: bare, params, asOf, start: '2026Q3', theories: off });
    expect(a.events.filter(x => ['policy-change', 'local-block', 'local-delay'].includes(x.kind))).toEqual([]);
    for (const id of HYPERSCALERS) a.entities[id].forEach((x, i) => expect(x.capex).toBeCloseTo(b.entities[id][i].capex, 3));
  });
});

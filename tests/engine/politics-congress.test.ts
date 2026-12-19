// Politics Task 5 (design 2026-12-19 §5.1, §6): Congress chooses a federal data-centre policy, weighing the veto.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { quantal } from '../../src/engine/games';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { congressOptions, decideCongress, vetoChance } from '../../src/engine/politics/congress';
import { initPolitics } from '../../src/engine/politics/state';
import { initPower } from '../../src/engine/power/sites';
import type { Conditions, EngineParams } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const shipped = loadTheories();
const C = {} as Conditions;
const withParam = (k: string, v: number): EngineParams => ({ ...params, [k]: { ...params[k], value: v } });

function at(q: string) {
  const view = asOfView(build, asOf);
  const s = initState(view, params, grid, '2026Q4');
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  s.politics = initPolitics(view, '2026Q4');
  s.q = grid.idx(q as never);
  return s;
}
const probs = (s: ReturnType<typeof at>, p = params) => {
  const o = congressOptions(s, C, p, shipped);
  const pr = quantal(o.map(x => x.utility), p.lambdaPolitics.value, 1);
  return Object.fromEntries(o.map((x, i) => [x.policy, pr[i]]));
};

describe('Congress', () => {
  it('grid-cost is preferred over a national pause under a Democratic Congress and a pro-data-centre President', () => {
    const s = at('2027Q4'); // H.R. 2347 (2026Q4) is not revisited for four quarters
    const p = probs(s);
    expect(p['grid-cost']).toBeGreaterThan(p.pause);
    expect(vetoChance('pause', s, params)).toBeGreaterThan(0.5);
    expect(p.permitting).toBeUndefined(); // already law: H.R. 2347 also changed permitting
  });

  it('a vetoed choice never takes effect and the reason says "vetoed"', () => {
    // a President only mildly pro (veto chance 0.6 on a pause), voters strongly against data centres, no filibuster
    const p = withParam('politicsPresidentLean', 0.6);
    const s = at('2027Q2');
    s.politics!.pollOppose = 1;
    s.politics!.federal = { policy: 'nothing', since: '2026Q4' };
    s.politics!.rows = [...s.politics!.rows, { jurisdiction: 'us', kind: 'control', date: '2027-01-03', value: 'D', detail: 'upper senate 62-38',
      asKnownAt: '2026-11-17', sourceUrl: 'https://x.example', sourceTitle: 't', retrieved: '2026-12-19', status: 'secondary' }];
    const big = withParam('politicsPartyLean', 3);
    const pp = { ...p, politicsPartyLean: big.politicsPartyLean, lambdaPolitics: { ...p.lambdaPolitics, value: 50 } };
    const before = s.politics!.federal.policy;
    const rec = decideCongress(s, C, pp, shipped)[0];
    expect(rec.playerId).toBe('us-congress');
    expect(rec.options[rec.chosen].label).toMatch(/pause/i);
    expect(rec.reason).toMatch(/vetoed/);
    expect(s.politics!.federal.pending).toBeUndefined();
    s.q++;
    decideCongress(s, C, pp, shipped);
    expect(s.politics!.federal.policy).toBe(before);
    expect(s.politics!.lastDecision['us-congress']).toBe('vetoed');
  });

  it('a two-thirds majority removes the veto chance', () => {
    const s = at('2027Q2');
    const row = (detail: string) => ({ jurisdiction: 'us', kind: 'control' as const, date: '2027-01-03', value: 'D', detail, asKnownAt: '2026-11-17',
      sourceUrl: 'https://x.example', sourceTitle: 't', retrieved: '2026-12-19', status: 'secondary' as const });
    s.politics!.rows = [...s.politics!.rows, row('upper senate 70-30'), row('lower house 300-135')];
    expect(vetoChance('pause', s, params)).toBe(0);
    expect(vetoChance('grid-cost', s, params)).toBe(0);
  });

  it('before 2027 the sitting Congress decides', () => {
    const early = at('2026Q4'), late = at('2027Q2');
    const lean = (s: ReturnType<typeof at>) => congressOptions(s, C, params, shipped).find(o => o.policy === 'grid-cost')!.parts.lean;
    expect(lean(early)).toBeLessThan(0); // the 119th, Republican, leans against restricting
    expect(lean(late)).toBeGreaterThan(0); // the 120th, Democratic, leans for it
    expect(decideCongress(early, C, params, shipped)[0].quarter).toBe('2026Q4');
  });

  it('a law is not revisited within the minimum gap', () => {
    const s = at('2027Q2');
    const rec = decideCongress(s, C, params, shipped)[0];
    expect(rec.options.map(o => o.label)).toEqual(['Make data centres pay grid costs']);
    expect(rec.reason).toMatch(/not revisit it before 2027Q4/);
  });

  it('a run before any poll is known offers Congress only "nothing"', () => {
    const view = asOfView(build, '2024-06-30');
    const s = initState(view, params, grid, '2024Q2');
    s.politics = initPolitics(view, '2024Q2');
    expect(congressOptions(s, C, params, shipped).map(o => o.policy)).toEqual(['nothing']);
  });
});

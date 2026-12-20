// Politics Task 4 (design 2026-12-19 §5.2, §6): each data-centre state chooses a policy each quarter.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { makeGrid } from '../../src/engine/grid';
import { initState, seedCloudVintages } from '../../src/engine/init';
import { CLOUDS } from '../../src/engine/layers/clouds';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { decideStates, partyScore, stateOptions } from '../../src/engine/politics/states';
import { initPolitics } from '../../src/engine/politics/state';
import { initPower } from '../../src/engine/power/sites';
import { quantal } from '../../src/engine/games';
import type { Conditions, Theories } from '../../src/engine/types';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const shipped = loadTheories();
const C = {} as Conditions;
const off = (th: Theories, id: string): Theories => ({ ...th, theories: { ...th.theories, [id]: { ...th.theories[id], enabled: false } } });

function at(q: string, view = asOfView(build, asOf), start = '2026Q4') {
  const s = initState(view, params, grid, start as never);
  seedCloudVintages(s, CLOUDS);
  s.theories = shipped;
  s.power = initPower(view, s, params, CLOUDS);
  s.politics = initPolitics(view, start as never);
  s.q = grid.idx(q as never);
  return s;
}
const prob = (s: ReturnType<typeof at>, st: string, th = shipped) => {
  const opts = stateOptions(s, C, params, th, st);
  const u = Object.fromEntries(opts.map(o => [o.label, o]));
  return { opts, u };
};
/** Quantal probabilities of each option (records of near-certain choices keep only the chosen option, so recompute). */
const pOf = (s: ReturnType<typeof at>, st: string, th = shipped) => {
  const opts = stateOptions(s, C, params, th, st);
  const pr = quantal(opts.map(o => o.utility), params.lambdaPolitics.value, 1);
  return Object.fromEntries(opts.map((o, i) => [o.label, pr[i]]));
};

describe('state players', () => {
  it('a Democratic governor and House with a restrict pledge lean to conditions or pause but are not certain to pause', () => {
    const s = at('2027Q2'); // Texas from its real start: SB 6 conditions, Hinojosa seated, House D, Senate R
    expect(s.politics!.states.TX.policy).toBe('conditions');
    const p = pOf(s, 'TX');
    expect(p['Pause new permits'] ?? 0).toBeLessThan(0.9);
    expect((p['Do nothing'] ?? 0) + (p.Loosen ?? 0)).toBeLessThan(0.5);
    // before the new governor is seated, the same state leans less to restricting (the outgoing government offers no
    // change then, so compare the party score itself)
    const before = at('2026Q4');
    expect(partyScore(s.politics!, 'TX', '2027Q2')).toBeGreaterThan(partyScore(before.politics!, 'TX', '2026Q4'));
    expect(stateOptions(before, {} as never, params, shipped, 'TX').map(o => o.label)).toEqual(['Set conditions']);
  });

  it('split control favours keeping the current policy', () => {
    const s = at('2027Q2');
    s.politics!.states.OH = { policy: 'nothing', since: '2026Q4' }; // governor D, legislature R
    s.politics!.states.CA = { policy: 'nothing', since: '2026Q4' }; // D trifecta
    const w = params.politicsStatusQuoWeight.value;
    expect(prob(s, 'OH').u['Do nothing'].parts.statusQuo).toBeCloseTo(2 * w, 9);
    expect(prob(s, 'CA').u['Do nothing'].parts.statusQuo).toBeCloseTo(w, 9);
    expect(prob(s, 'OH').u['Set conditions'].parts.statusQuo).toBe(0);
    const keepOn = pOf(s, 'OH')['Do nothing'], keepOff = pOf(s, 'OH', off(shipped, 'vetoPlayers'))['Do nothing'];
    expect(keepOn).toBeGreaterThan(keepOff);
  });

  it('states copy neighbours when diffusion is on', () => {
    const s = at('2027Q2');
    for (const st of Object.keys(s.politics!.states)) s.politics!.states[st] = { policy: st === 'PA' ? 'nothing' : 'pause', since: '2026Q4' };
    const on = pOf(s, 'PA')['Pause new permits'], offP = pOf(s, 'PA', off(shipped, 'policyDiffusion'))['Pause new permits'];
    expect(on).toBeGreaterThan(offP);
    expect(prob(s, 'PA').u['Pause new permits'].parts.diffusion).toBeCloseTo(params.politicsDiffusionWeight.value, 9); // all PJM peers paused
  });

  it('a run from 2024Q2 offers only "nothing" to every state (no poll or position known yet)', () => {
    const s = at('2024Q2', asOfView(build, '2024-06-30'), '2024Q2');
    const recs = decideStates(s, C, params, shipped);
    expect(recs.length).toBe(Object.keys(s.politics!.states).length);
    for (const r of recs) expect(r.options.map(o => o.label)).toEqual(['Do nothing']);
    expect(Object.values(s.politics!.states).every(x => x.policy === 'nothing' && x.pending === undefined)).toBe(true);
  });

  it('choices take effect the next quarter', () => {
    const s = at('2027Q2');
    s.politics!.states.TX = { policy: 'nothing', since: '2026Q4' };
    const rec = decideStates(s, C, params, shipped).find(r => r.playerId === 'state-TX')!;
    expect(rec.question).toBe('Data-centre policy this quarter?');
    const chosen = rec.options[rec.chosen].label;
    expect(s.politics!.states.TX.policy).toBe('nothing'); // not yet
    s.q++;
    decideStates(s, C, params, shipped);
    const want = { 'Do nothing': 'nothing', 'Set conditions': 'conditions', 'Pause new permits': 'pause', Loosen: 'loosen' }[chosen];
    expect(s.politics!.states.TX.policy).toBe(want);
    if (want !== 'nothing') expect(s.politics!.states.TX.since).toBe('2027Q3');
  });

  it('an enacted policy that starts later is applied on its date and the state does not decide over it', () => {
    const s = at('2026Q4');
    expect(s.politics!.states.VA.pending).toBe('conditions');
    expect(decideStates(s, C, params, shipped).find(r => r.playerId === 'state-VA')).toBeUndefined();
    s.q++;
    decideStates(s, C, params, shipped);
    expect(s.politics!.states.VA).toMatchObject({ policy: 'conditions', since: '2027Q1' });
  });
});

// Politics Task 9 (design 2026-12-19 §6, Review Focus): hard checks on the shipped run and the degenerate-settings warnings.
import { describe, expect, it } from 'vitest';
import { asOfView } from '../../src/engine/asof';
import { latestBuildDate } from '../../src/engine/backtest';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { pledgeSeating, politicsWarnings } from '../../src/engine/politics/checks';
import { applyPending, initPolitics } from '../../src/engine/politics/state';
import { runOnePath } from '../../src/engine/run';
import type { PoliticsQuarter, RunResult } from '../../src/engine/types';

const build = loadBuild();
const asOf = latestBuildDate(build);
const run = runOnePath({ build, params: loadParams(), asOf, start: '2026Q3', theories: loadTheories() });
const rows = build.politics!.rows.filter(r => r.asKnownAt <= asOf);

describe('politics checks', () => {
  it('the restrict pledges are seated on their recorded dates', () => {
    expect(pledgeSeating(rows)).toMatchObject({ TX: '2027Q1', GA: '2027Q1', OH: '2027Q1' });
  });

  it('no state pauses before its government is seated', () => {
    const seat = pledgeSeating(rows);
    for (const q of run.politics!) for (const [st, x] of Object.entries(q.states))
      if (seat[st] && x.policy === 'pause') expect(q.quarter >= seat[st]).toBe(true);
  });

  it('warns when no state ever changes policy', () => {
    const still: RunResult = { ...run, events: run.events.filter(e => e.kind !== 'policy-change') };
    expect(politicsWarnings(still, rows)).toContain('no state ever changes its data-centre policy');
  });

  it('warns when every restricting-pledge state pauses within 2 quarters of seating', () => {
    const paused = (q: PoliticsQuarter): PoliticsQuarter => ({ ...q, states: Object.fromEntries(Object.entries(q.states).map(([st, x]) =>
      [st, ['TX', 'GA', 'OH'].includes(st) && q.quarter >= '2027Q2' ? { ...x, policy: 'pause' } : x])) });
    const all: RunResult = { ...run, politics: run.politics!.map(paused) };
    expect(politicsWarnings(all, rows)).toContain('every state with a restrict pledge pauses within 2 quarters of seating (GA, OH, TX)');
  });

  it('a rules-mode run has no politics warnings', () => {
    expect(politicsWarnings({ ...run, politics: undefined }, rows)).toEqual([]);
  });
});

describe('politics start-up fixes', () => {
  it('a pending federal law takes effect as its cost rule, with its other parts still law', () => {
    const pol = initPolitics(asOfView(build, asOf), '2026Q3');
    expect(pol.federal).toMatchObject({ policy: 'nothing', pending: 'grid-cost', pendingFrom: '2026Q4' });
    applyPending(pol, '2026Q4');
    expect(pol.federal).toMatchObject({ policy: 'grid-cost', changed: '2026Q4', alsoEnacted: ['permitting'] });
  });
  it('an outgoing government with an elected successor of another party does not change policy', () => {
    const tx = run.decisions.filter(d => d.playerId === 'state-TX' && d.quarter < '2027Q1');
    expect(tx.length).toBeGreaterThan(0);
    for (const d of tx) expect(d.options.map(o => o.label)).toEqual(['Set conditions']);
    expect(tx.at(-1)!.reason).toMatch(/new government .* seated/);
    expect(run.events.some(e => e.kind === 'policy-change' && e.entityId === 'state-TX' && e.quarter <= '2027Q1')).toBe(false);
  });
});

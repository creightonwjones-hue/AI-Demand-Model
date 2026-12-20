import { describe, expect, it } from 'vitest';
import { allTheoriesOn } from '../engine/games-config';
import { decisionHtml, latestDecision } from '../../src/app/decision-view';
import { solveTree } from '../../src/engine/games';
import { latestBuildDate } from '../../src/engine/backtest';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';
import type { DecisionRecord } from '../../src/engine/types';

const names = { microsoft: 'Microsoft', openai: 'OpenAI', oracle: 'Oracle', '<x>': '<b>Evil</b>' };
const base = { quarter: '2027Q1', reason: 'Because <reasons>', chosen: 1 } as const;
const opt = (label: string, utility: number, prob: number) => ({ label, utility, prob, parts: { a: utility } });

const records: DecisionRecord[] = [
  { ...base, playerId: 'microsoft', game: 'payoff-table', question: 'How fast?', options: [opt('Hold', 0.1, 0.3), opt('+10%', 0.2, 0.7)],
    table: { rowLabel: 'Own', colLabels: ['Rivals hold', 'Rivals +10%'], rows: [{ label: 'Hold', cells: [0.1, 0.05] }, { label: '+10%', cells: [0.2, 0.15] }], chosen: [1, 1] } },
  { ...base, playerId: 'openai', game: 'game-tree', question: 'What to do?', options: [opt('Pay', -10, 0.2), opt('Walk away', -3, 0.8)],
    tree: solveTree({ id: 'r', mover: 'openai', label: 'Due', children: [
      { id: 'p', label: 'Pay', payoffs: { openai: -10e9, oracle: 10e9 } },
      { id: 'w', label: 'Walk away', mover: 'oracle', children: [
        { id: 'a', label: 'Accept', payoffs: { openai: -1e9, oracle: 4e9 } },
        { id: 'e', label: 'Enforce', payoffs: { openai: -2e9, oracle: 5e9 }, note: 'Take-or-pay terms not public: assumed half enforceable' } ] } ] }, 5) },
  { ...base, chosen: 0, playerId: 'oracle', game: 'bargaining', question: 'New loan?', options: [{ label: 'Borrow', utility: 1, prob: 1, parts: { surplus: 3, borrowerOutside: 1, borrowerShare: 2, lenderShare: 1, spread: 4.5 } }] },
  { ...base, playerId: 'nvidia', game: 'repeated', question: 'Honour?', options: [opt('Honour', -5e9, 0.9), opt('Contest', -40e9, 0.1)] },
  { ...base, chosen: 0, playerId: 'us-government', game: 'policy', question: 'Change rules?', options: [opt('Tighten', 0.2, 0.2), opt('Hold', 1.1, 0.7), opt('Loosen', 0.3, 0.1)],
    theories: { publicInterest: 0.3, regulatoryCapture: 0, publicChoice: 0.2, baptistsBootleggers: 0, pathDependence: 0.5 } },
];

describe('decision view', () => {
  it.each(records.map(r => [r.game, r] as const))('renders a %s with the reason, quarter and the phase 6 note', (_, r) => {
    const html = decisionHtml(r, names);
    expect(html).toMatch(/Q1 2027/);
    expect(html).toMatch(/Because &lt;reasons&gt;/);
    expect(html).toMatch(/Most likely choice shown; the range of outcomes \(phase 6\) varies it/);
    expect(html).toMatch(/class="[^"]*chosen/);
  });
  it('marks the chosen cell of a payoff table', () => {
    const html = decisionHtml(records[0], names);
    expect((html.match(/<td class="[^"]*chosen/g) ?? []).length).toBe(1);
  });
  it('shows a game tree\'s assumption text', () => expect(decisionHtml(records[1], names)).toMatch(/assumed half enforceable/));
  it('escapes every name and label', () => {
    const evil: DecisionRecord = { ...records[4], playerId: '<x>', question: '<script>', options: [opt('<img>', 1, 1)], chosen: 0 };
    const html = decisionHtml(evil, names);
    expect(html).not.toMatch(/<script>|<img>|<b>Evil/);
    expect(html).toMatch(/&lt;b&gt;Evil/);
  });
  it('shows each theory\'s share in a policy decision', () => expect(decisionHtml(records[4], names)).toMatch(/Path dependence/));
});

describe('latest decision for a company', () => {
  const build = loadBuild();
  const run = runOnePath({ build, params: loadParams(), asOf: latestBuildDate(build), start: '2026Q3', theories: allTheoriesOn() });
  it('finds the most recent non-trivial decision at or before the quarter', () => {
    const d = latestDecision(run.decisions, 'meta', '2027Q4')!;
    expect(d.playerId).toBe('meta');
    expect(d.quarter <= '2027Q4').toBe(true);
    expect(d.options.length).toBeGreaterThan(1);
  });
  it('returns nothing when the company made no decision (rules mode)', () => expect(latestDecision([], 'meta', '2027Q4')).toBeUndefined());
});

describe('capex decision parts', () => {
  it('decision view shows the four parts and the signal split', () => {
    const parts = { profit: 0.4, waiting: -0.1, behind: -0.05, caughtOut: -0.2, financingRisk: 0, tobinsQ: 0.01, empire: 0,
      'caught:capexOcf': -0.15, 'caught:transformer': -0.05, 'caught:idle': 0 };
    const r: DecisionRecord = { ...base, chosen: 0, playerId: 'microsoft', game: 'payoff-table', question: 'How fast to grow AI capex this quarter?',
      options: [{ label: '+10%', utility: 0.06, prob: 1, parts }] };
    const html = decisionHtml(r, names);
    for (const label of ['Profit', 'Waiting cost', 'Missing out', 'Caught out', 'capex against cash flow', 'transformer lead time'])
      expect(html).toContain(label);
    expect(html).not.toContain('idle capacity'); // zero parts are left out
  });
});

// Politics Task 8 (design 2026-12-19 §9): state and Congress decisions show their parts, each tagged an assumption.
describe('politics decisions', () => {
  it('state decision shows its parts and assumption tags', () => {
    const parts = { lean: 0.4, voters: 0.14, jobs: -0.06, competition: 0, diffusion: 0.18, statusQuo: 0.5 };
    const d: DecisionRecord = { quarter: '2027Q2', playerId: 'state-TX', game: 'policy', question: 'Data-centre policy this quarter?', chosen: 1,
      reason: 'Set conditions: keeping the current policy (+0.50) and party lean (+0.40) weigh most for TX.',
      options: [{ label: 'Do nothing', utility: 0.2, prob: 0.1, parts }, { label: 'Set conditions', utility: 1.1, prob: 0.8, parts }] };
    const html = decisionHtml(d, { 'state-TX': 'Texas' });
    expect(html).toContain('Texas');
    for (const label of ['Party lean', 'Voter pressure', 'Jobs and tax revenue', 'Neighbours’ policies', 'Keeping the current policy']) expect(html).toContain(label);
    expect(html).toMatch(/assumption/i);
    expect(html).toContain('80%');
  });
  it('Congress shows the veto risk part', () => {
    const d: DecisionRecord = { quarter: '2027Q4', playerId: 'us-congress', game: 'policy', question: 'Federal data-centre law this quarter?', chosen: 0,
      reason: 'x', options: [{ label: 'National pause on new permits', utility: 0.1, prob: 0.6, parts: { lean: 1, voters: 0.3, jobs: -0.6, statusQuo: 0, vetoRisk: -0.6 } }] };
    expect(decisionHtml(d, { 'us-congress': 'Congress' })).toContain('Chance of a veto');
  });
});

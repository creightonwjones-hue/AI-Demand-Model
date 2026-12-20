// State players (politics design 2026-12-19 §5.2, §6): each model state (governor and legislature together) chooses a
// data-centre policy each quarter — nothing, conditions, pause new permits, or loosen — by quantal response over a sum of
// parts. Party control and the governor's pledge set a lean (always on); five switchable theories add voter pressure,
// jobs and tax revenue, competition for investment, copying neighbours, and a status-quo pull under split control.
// A choice takes effect the next quarter.
import type { QuarterKey } from '../../data/schema';
import { theoryOn, makeRecord, compactRecord } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import { localRate } from './effects';
import { applyPending, lockedUntil, nextQuarter, splitRequest, type PoliticsState, type Policy } from './state';

export const STATE_OPTIONS: readonly { policy: Policy; label: string; restrict: number }[] = [
  { policy: 'nothing', label: 'Do nothing', restrict: 0 },
  { policy: 'conditions', label: 'Set conditions', restrict: 0.5 },
  { policy: 'pause', label: 'Pause new permits', restrict: 1 },
  { policy: 'loosen', label: 'Loosen', restrict: -0.5 },
];
const PART_NAMES: Record<string, string> = { lean: 'party lean', voters: 'voter pressure', jobs: 'jobs and tax revenue',
  competition: 'losing projects to neighbours', diffusion: 'neighbours\u2019 policies', statusQuo: 'keeping the current policy' };
const QUARTERS_PER_YEAR = 4;
const PARTY: Record<string, number> = { D: 1, R: -1, split: 0 };

const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;

/** Party control in quarter q (seats on their recorded dates): each seat's latest control row by then. */
export function controlAt(pol: PoliticsState, st: string, q: QuarterKey): { seats: Record<string, { value: string; date: string }>; split: boolean } {
  const seats: Record<string, { value: string; date: string }> = {};
  for (const r of pol.rows) {
    if (r.jurisdiction !== st || r.kind !== 'control' || dateQuarter(r.date) > q) continue;
    const seat = r.detail.split(' ')[0];
    if (!seats[seat] || r.date >= seats[seat].date) seats[seat] = { value: r.value, date: r.date };
  }
  const parties = new Set(['governor', 'upper', 'lower'].map(k => seats[k]?.value).filter(Boolean));
  return { seats, split: parties.size > 1 };
}

/** A governor of another party already elected (a control row known at as-of, dated after q): the quarter they are
 *  seated. The outgoing government does not change data-centre policy before then. */
export function incomingGovernment(pol: PoliticsState, st: string, q: QuarterKey): QuarterKey | undefined {
  const now = controlAt(pol, st, q).seats.governor;
  const next = pol.rows.filter(r => r.jurisdiction === st && r.kind === 'control' && r.detail.split(' ')[0] === 'governor' && dateQuarter(r.date) > q)
    .sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  return now && next && next.value !== now.value ? dateQuarter(next.date) : undefined;
}

/** −1 (pro) … +1 (restrict): mean party score of governor and both chambers, blended 50/50 with the seated governor's
 *  pledge (a pledge counts once the governor who made it is seated). */
export function partyScore(pol: PoliticsState, st: string, q: QuarterKey): number {
  const { seats } = controlAt(pol, st, q);
  const vals = ['governor', 'upper', 'lower'].map(k => seats[k]).filter(Boolean).map(x => PARTY[x.value] ?? 0);
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const gov = seats.governor;
  const pledge = pol.rows.filter(r => r.jurisdiction === st && r.kind === 'position' && gov && r.date <= gov.date).at(-1);
  return pledge ? 0.5 * mean + 0.5 * Number(pledge.value) : mean;
}

/** Share of the state's planned data-centre projects hit by local blocks or delays in a year. */
const localShare = (s: EngineState, st: string, p: EngineParams) => localRate(s, st, p) * QUARTERS_PER_YEAR;

/** Share of the state's new request MW lost to other states (or regions) under `policy`, against doing nothing. */
function lostShare(s: EngineState, st: string, policy: Policy, p: EngineParams): number {
  const pol = s.politics!;
  const regions = Object.keys(pol.stateShares).filter(r => r !== 'us-other' && pol.stateShares[r][st] !== undefined);
  const placed = (pp: Policy) => {
    const tmp = { politics: { ...pol, states: { ...pol.states, [st]: { ...pol.states[st], policy: pp } } } };
    return regions.reduce((t, r) => t + (splitRequest(tmp, r, 1, p)?.find(x => x.state === st)?.mw ?? 0), 0);
  };
  const base = placed('nothing');
  return base > 0 ? (base - placed(policy)) / base : 0;
}

/** Other model states sharing a power region with `st` (all other model states when it shares none). */
function peers(pol: PoliticsState, st: string): string[] {
  const near = new Set<string>();
  for (const [r, shares] of Object.entries(pol.stateShares)) if (r !== 'us-other' && st in shares) for (const o of Object.keys(shares)) near.add(o);
  near.delete(st);
  return near.size ? [...near] : Object.keys(pol.states).filter(o => o !== st);
}

/** The state's options this quarter with their parts. Only "nothing" before the state has a recorded control row and a
 *  national poll is known (a run from before 2026 cannot act on data it could not know). */
export function stateOptions(s: EngineState, _c: Conditions, p: EngineParams, th: Theories, st: string) {
  const pol = s.politics!;
  const q = s.grid.quarters[s.q];
  const { split, seats } = controlAt(pol, st, q);
  const known = pol.pollOppose !== undefined && Object.keys(seats).length > 0;
  const current = pol.states[st].policy;
  const score = partyScore(pol, st, q);
  const voters = (pol.pollOppose ?? 0.5) - 0.5 + localShare(s, st, p);
  const near = peers(pol, st);
  const locked = lockedUntil(pol.states[st], q, p) ?? incomingGovernment(pol, st, q);
  return STATE_OPTIONS.filter(o => (locked ? o.policy === current : known || o.policy === 'nothing')).map(o => {
    const parts: Record<string, number> = {
      lean: param(p, 'politicsPartyLean') * score * o.restrict,
      voters: theoryOn(th, 'voterPressure') * param(p, 'politicsVoterWeight') * voters * o.restrict,
      jobs: -theoryOn(th, 'interestGroups') * param(p, 'politicsJobsWeight') * (pol.loadShare[st] ?? 0) * o.restrict,
      competition: -theoryOn(th, 'stateCompetition') * param(p, 'politicsCompetitionWeight') * (known ? lostShare(s, st, o.policy, p) : 0),
      diffusion: theoryOn(th, 'policyDiffusion') * param(p, 'politicsDiffusionWeight')
        * (near.length ? near.filter(n => pol.states[n]?.policy === o.policy).length / near.length : 0),
      statusQuo: theoryOn(th, 'vetoPlayers') * param(p, 'politicsStatusQuoWeight') * (1 + (split ? 1 : 0)) * (o.policy === current ? 1 : 0),
    };
    return { label: o.label, policy: o.policy, utility: Object.values(parts).reduce((a, b) => a + b, 0), parts };
  });
}

const top2 = (parts: Record<string, number>) => Object.entries(parts).filter(([, v]) => v !== 0)
  .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2).map(([k, v]) => `${PART_NAMES[k] ?? k} (${v >= 0 ? '+' : ''}${v.toFixed(2)})`);

/** Each state decides; the choice is stored as pending for the next quarter. A state with an enacted law still to take
 *  effect does not decide over it. */
export function decideStates(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const pol = s.politics;
  if (!pol) return [];
  const q = s.grid.quarters[s.q];
  applyPending(pol, q);
  const out: DecisionRecord[] = [];
  for (const st of Object.keys(pol.states).sort()) {
    if (pol.states[st].pending !== undefined) continue;
    const opts = stateOptions(s, c, p, th, st);
    const rec = makeRecord({ quarter: q, playerId: `state-${st}`, game: 'policy', question: 'Data-centre policy this quarter?',
      lambda: param(p, 'lambdaPolitics'), scale: 1, options: opts.map(({ label, utility, parts }) => ({ label, utility, parts })),
      reason: o => lockedUntil(pol.states[st], q, p) ? `${o.label}: ${st} changed its policy in ${pol.states[st].changed}; the next change can come from ${lockedUntil(pol.states[st], q, p)}.`
        : incomingGovernment(pol, st, q) ? `${o.label}: a new government of another party is elected in ${st} and is seated in ${incomingGovernment(pol, st, q)}, so the outgoing one keeps the policy.`
        : opts.length === 1 ? `${o.label}: no poll or party record known yet, so ${st} keeps its policy.`
        : `${o.label}: ${top2(o.parts).join(' and ') || 'no part favours a change'} weigh most for ${st}.` });
    const choice = opts[rec.chosen].policy;
    pol.lastDecision[`state-${st}`] = choice;
    if (choice !== pol.states[st].policy) { pol.states[st].pending = choice; pol.states[st].pendingFrom = nextQuarter(q); }
    out.push(compactRecord(rec, false));
  }
  return out;
}

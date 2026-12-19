// Congress (politics design 2026-12-19 §5.1, §6): one player choosing a federal data-centre policy each quarter —
// nothing, a grid-cost rule, a permitting change, a national pause on new permits, or preempting state rules. A choice
// becomes law only past two veto players (Tsebelis 2002): the President, whose lean is fixed pro-data-centre (not a
// player), unless both chambers hold two thirds; and a Senate filibuster by the minority party, unless the majority
// holds 60 seats. Congress weighs the chance of a veto, so it prefers what can pass. The sitting Congress (by recorded
// control dates) decides; a choice takes effect the next quarter.
import type { QuarterKey } from '../../data/schema';
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import { applyPending, lockedUntil, nextQuarter, type FederalPolicy } from './state';
import { controlAt } from './states';

export const CONGRESS_OPTIONS: readonly { policy: FederalPolicy; label: string; restrict: number }[] = [
  { policy: 'nothing', label: 'Do nothing', restrict: 0 },
  { policy: 'grid-cost', label: 'Make data centres pay grid costs', restrict: 0.4 },
  { policy: 'permitting', label: 'Speed up permits', restrict: -0.2 },
  { policy: 'pause', label: 'National pause on new permits', restrict: 1 },
  { policy: 'preempt', label: 'Override state limits', restrict: -1 },
];
const PARTY: Record<string, number> = { D: 1, R: -1, split: 0 };
const PART_NAMES: Record<string, string> = { lean: 'party lean', voters: 'voter pressure', jobs: 'jobs and investment',
  statusQuo: 'keeping the current law', vetoRisk: 'chance of a veto' };
const QUARTERS_PER_YEAR = 4;
const SENATE_FILIBUSTER = 60, TWO_THIRDS = 2 / 3;
const VETO_ENACT_BELOW = 0.5;

/** Majority seat share in a chamber from its control row's detail ("senate 56-44 …"). */
function seatShare(detail: string | undefined): number {
  const m = /(\d+)-(\d+)/.exec(detail ?? '');
  return m ? Number(m[1]) / (Number(m[1]) + Number(m[2])) : 0.5;
}
function congressAt(s: EngineState, q: QuarterKey) {
  const pol = s.politics!;
  const { seats } = controlAt(pol, 'us', q);
  const detail = (seat: string) => pol.rows.filter(r => r.jurisdiction === 'us' && r.kind === 'control' && r.detail.startsWith(seat)
    && r.date === seats[seat]?.date).at(-1)?.detail;
  const up = PARTY[seats.upper?.value ?? 'split'] ?? 0, low = PARTY[seats.lower?.value ?? 'split'] ?? 0;
  const pres = PARTY[seats.president?.value ?? 'split'] ?? 0;
  const senate = detail('upper'), house = detail('lower');
  const senateSeats = Number(/(\d+)-/.exec(senate ?? '')?.[1] ?? 0);
  return { score: (up + low) / 2, minority: -up, split: up !== low || (pres !== 0 && pres !== Math.sign(up + low)),
    twoThirds: up === low && seatShare(senate) >= TWO_THIRDS && seatShare(house) >= TWO_THIRDS, filibusterProof: senateSeats >= SENATE_FILIBUSTER };
}

const restrictOf = (o: FederalPolicy) => CONGRESS_OPTIONS.find(x => x.policy === o)!.restrict;
/** How much more restrictive the option is than the current law (veto players block changes, not levels). */
const change = (option: FederalPolicy, s: EngineState) => restrictOf(option) - restrictOf(s.politics!.federal.policy);
/** The President's veto: lean (pro = +1) × the change in restrictiveness, in [0, 1]; none against two thirds of both chambers. */
export function presidentVeto(option: FederalPolicy, s: EngineState, p: EngineParams): number {
  if (congressAt(s, s.grid.quarters[s.q]).twoThirds) return 0;
  return Math.min(1, Math.max(0, param(p, 'politicsPresidentLean') * change(option, s)));
}
/** A Senate filibuster by the minority party against a change it leans against; none when the majority holds 60 seats. */
export function filibuster(option: FederalPolicy, s: EngineState): number {
  const c = congressAt(s, s.grid.quarters[s.q]);
  return c.filibusterProof ? 0 : Math.min(1, Math.max(0, -c.minority * change(option, s)));
}
/** Chance a choice does not become law: keeping the current law needs no new law (0); else 1 − (1 − veto)(1 − filibuster). */
export function vetoChance(option: FederalPolicy, s: EngineState, p: EngineParams): number {
  if (option === s.politics!.federal.policy) return 0;
  return 1 - (1 - presidentVeto(option, s, p)) * (1 - filibuster(option, s));
}

/** Congress's options with their parts; utility = (1 − veto chance) × the other parts. Only "nothing" before a national
 *  poll is known (a run from before 2026 cannot act on data it could not know). */
export function congressOptions(s: EngineState, _c: Conditions, p: EngineParams, th: Theories) {
  const pol = s.politics!;
  const q = s.grid.quarters[s.q];
  const c = congressAt(s, q);
  const known = pol.pollOppose !== undefined;
  const voters = (pol.pollOppose ?? 0.5) - 0.5 + (pol.localRisk.blockPerQuarter + pol.localRisk.delayPerQuarter) * QUARTERS_PER_YEAR;
  const national = Object.values(pol.loadShare).reduce((a, b) => a + b, 0); // modelled share of US data-centre load
  const vp = theoryOn(th, 'vetoPlayers');
  // A policy enacted in the same law as the current one is already law, not a new choice (H.R. 2347: grid costs and permits).
  const already = (pol.federal.alsoEnacted ?? []).filter(x => x !== pol.federal.policy);
  const locked = lockedUntil(pol.federal, q, p);
  return CONGRESS_OPTIONS.filter(o => (locked ? o.policy === pol.federal.policy : (known || o.policy === 'nothing') && !already.includes(o.policy))).map(o => {
    const base: Record<string, number> = {
      lean: param(p, 'politicsPartyLean') * c.score * o.restrict,
      voters: theoryOn(th, 'voterPressure') * param(p, 'politicsVoterWeight') * voters * o.restrict,
      jobs: -theoryOn(th, 'interestGroups') * param(p, 'politicsJobsWeight') * national * o.restrict,
      statusQuo: vp * param(p, 'politicsStatusQuoWeight') * (1 + (c.split ? 1 : 0)) * (o.policy === pol.federal.policy ? 1 : 0),
    };
    const sum = Object.values(base).reduce((a, b) => a + b, 0);
    const veto = vp ? vetoChance(o.policy, s, p) : 0;
    const parts: Record<string, number> = { ...base, vetoRisk: -veto * sum };
    return { label: o.label, policy: o.policy, veto, utility: sum + parts.vetoRisk, parts };
  });
}

/** Congress decides. On the One path the choice is enacted (pending next quarter) when its veto chance is below one half;
 *  otherwise it is recorded as vetoed (or filibustered) and the law is unchanged. */
export function decideCongress(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const pol = s.politics;
  if (!pol) return [];
  const q = s.grid.quarters[s.q];
  applyPending(pol, q);
  if (pol.federal.pending !== undefined) return [];
  const opts = congressOptions(s, c, p, th);
  const current = CONGRESS_OPTIONS.find(o => o.policy === pol.federal.policy)!.label.toLowerCase();
  const rec = makeRecord({ quarter: q, playerId: 'us-congress', game: 'policy', question: 'Federal data-centre law this quarter?',
    lambda: param(p, 'lambdaPolitics'), scale: 1, options: opts.map(({ label, utility, parts }) => ({ label, utility, parts })),
    reason: (o, all) => {
      const x = opts[all.indexOf(o)];
      const why = Object.entries(o.parts).filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2)
        .map(([k, v]) => `${PART_NAMES[k] ?? k} (${v >= 0 ? '+' : ''}${v.toFixed(2)})`).join(' and ');
      const until = lockedUntil(pol.federal, q, p);
      if (until) return `${o.label}: enacted in ${pol.federal.changed}; Congress does not revisit it before ${until}.`;
      if (opts.length === 1) return `${o.label}: no national poll known yet, so the law stays as it is.`;
      if (x.veto >= VETO_ENACT_BELOW) {
        const pv = presidentVeto(x.policy, s, p), fb = filibuster(x.policy, s);
        return `${o.label}: Congress prefers it (${why}), but it is ${pv >= fb ? 'vetoed by the President' : 'blocked by a Senate filibuster'} `
          + `(${Math.round(x.veto * 100)}% chance), so ${current} stays the law.`;
      }
      return `${o.label}: ${why || 'nothing favours a change'} weigh most${x.veto > 0 ? `; ${Math.round(x.veto * 100)}% chance of a veto` : ''}.`;
    } });
  const x = opts[rec.chosen];
  if (x.veto >= VETO_ENACT_BELOW) pol.lastDecision['us-congress'] = 'vetoed';
  else {
    pol.lastDecision['us-congress'] = x.policy;
    if (x.policy !== pol.federal.policy) { pol.federal.pending = x.policy; pol.federal.pendingFrom = nextQuarter(q); }
  }
  return [compactRecord(rec, false)];
}

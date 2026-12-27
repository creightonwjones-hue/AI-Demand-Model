// Data-centre politics state (design 2026-12-19 §5, §6): each model state's and the federal data-centre policy, set at
// the start from enacted policies known at the as-of date and changed later only by the players (politics/players.ts).
// Games mode only.
import { addQuarters } from '../../data/quarters';
import type { PoliticsRow, QuarterKey } from '../../data/schema';
import type { AsOfData } from '../asof';
import { politicsEstimate } from '../estimates';
import type { EngineState } from '../init';
import { param } from '../params';
import type { EngineParams } from '../types';

export type Policy = 'nothing' | 'conditions' | 'pause' | 'loosen';
export type FederalPolicy = 'nothing' | 'grid-cost' | 'permitting' | 'pause' | 'preempt';
export const STATE_POLICIES: readonly Policy[] = ['nothing', 'conditions', 'pause', 'loosen'];
export const FEDERAL_POLICIES: readonly FederalPolicy[] = ['nothing', 'grid-cost', 'permitting', 'pause', 'preempt'];

export interface PoliticsState {
  /** `pending` takes effect in quarter `pendingFrom` (a player's choice: the next quarter; an enacted law: its date). */
  /** `changed`: the quarter the current policy was enacted (recorded or chosen); absent when none has been. */
  states: Record<string, { policy: Policy; since: QuarterKey; pending?: Policy; pendingFrom?: QuarterKey; changed?: QuarterKey }>;
  /** `alsoEnacted`: other policies enacted in the same law as the current one (still law, not offered again). */
  federal: { policy: FederalPolicy; since: QuarterKey; pending?: FederalPolicy; pendingFrom?: QuarterKey; alsoEnacted?: FederalPolicy[]; pendingAlso?: FederalPolicy[]; changed?: QuarterKey };
  /** Each jurisdiction's choice in its latest decision (players fill it). */
  lastDecision: Record<string, Policy | FederalPolicy | 'vetoed'>;
  /** Each power region's data-centre load split over its model states, known at the as-of date (Python estimate). */
  stateShares: Record<string, Record<string, number>>;
  /** Political rows known at the as-of date (control, positions, policies, bills). */
  rows: readonly PoliticsRow[];
  /** Latest national poll share opposing a nearby data centre known at as-of; undefined before the first poll. */
  pollOppose?: number;
  /** Each model state's share of US data-centre load (latest known). */
  loadShare: Record<string, number>;
  /** Local block and delay rates per quarter known at as-of (Python estimate; zeros when none). */
  localRisk: { blockPerQuarter: number; delayPerQuarter: number; delayQuarters: number };
  /** Each state's (and `us`) latest year-on-year rise in the average retail electricity price (EIA), as a share. */
  priceRise: Record<string, number>;
  /** MW of each owner's planned sites removed by local blocks so far (effects.ts). */
  blockedMw: Record<string, number>;
  /** Share of the planned US pipeline inside local moratoria, latest known; undefined before the first figure. */
  moratoriaShare?: number;
  /** US power held back by opposition: GW by the quarter it arrives, GW lost for good, and the total missing (capacity.ts). */
  held?: { from: number; late: Record<string, number>; lost: number; gw: number };
}

const qn = (q: QuarterKey) => Number(q.slice(0, 4)) * 4 + Number(q[5]) - 1;
const quartersBetween = (a: QuarterKey, b: QuarterKey) => qn(b) - qn(a);
const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;
/** When one date enacts several federal policies, the one with a cost effect leads (H.R. 2347: grid costs and permits). */
const FEDERAL_RANK: Record<FederalPolicy, number> = { pause: 4, preempt: 3, 'grid-cost': 2, permitting: 1, nothing: 0 };

/** Starting policies: the latest enacted policy row known at as-of in effect by the start quarter; an enacted row that
 *  starts later is pending (it takes effect the quarter after the start, as a player's choice would). */
export function initPolitics(view: AsOfData, start: QuarterKey): PoliticsState {
  const rows = view.politics.rows.filter(r => r.kind === 'policy');
  const pick = <P extends string>(j: string, allowed: readonly P[], rank: (p: P) => number) => {
    let policy = 'nothing' as P, since = start, pending: P | undefined, pendingFrom: QuarterKey | undefined, changed: QuarterKey | undefined;
    const mine = rows.filter(r => r.jurisdiction === j && (allowed as readonly string[]).includes(r.value))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a.value as P) - rank(b.value as P)));
    for (const r of mine) {
      const q = dateQuarter(r.date);
      if (q <= start) { policy = r.value as P; since = q; changed = q; }
      else if (pending === undefined || (q === pendingFrom && rank(r.value as P) > rank(pending))) { pending = r.value as P; pendingFrom = q; }
    }
    return { policy, since, ...(changed !== undefined ? { changed } : {}), ...(pending !== undefined ? { pending, pendingFrom } : {}) };
  };
  const states = Object.fromEntries(view.politics.states.map(st => [st, pick<Policy>(st, STATE_POLICIES, () => 0)]));
  const est = view.politics.states.length ? politicsEstimate(view.estimates, view.asOf) : undefined;
  // Polls differ a lot by pollster and wording, so take the mean of the last half year instead of whichever came last.
  const polls = view.series('dc-poll-oppose-us'), halfYearAgo = Date.parse(view.asOf) - 183 * 86400e3;
  const recent = polls.filter(x => Date.parse(x.date) >= halfYearAgo), used = recent.length ? recent : polls.slice(-1);
  const poll = used.length ? used.reduce((t, x) => t + x.value, 0) / used.length : undefined;
  const moratoria = view.series('dc-moratoria-pipeline-share').at(-1)?.value;
  const rise = (id: string) => { const pts = view.series(id); const a = pts.at(-1), b = pts.at(-2);
    return a && b && b.value > 0 ? a.value / b.value - 1 : 0; };
  const priceRise = Object.fromEntries([...view.politics.states, 'US'].map(st => [st === 'US' ? 'us' : st, rise(`elec-price-${st.toLowerCase()}`)]));
  const loadShare = Object.fromEntries(view.politics.states.map(st => [st, view.series(`dc-load-share-${st.toLowerCase()}`).at(-1)?.value ?? 0]));
  const federal: PoliticsState['federal'] = pick<FederalPolicy>('us', FEDERAL_POLICIES, p => FEDERAL_RANK[p]);
  const sameLaw = rows.filter(r => r.jurisdiction === 'us' && dateQuarter(r.date) === federal.since && (FEDERAL_POLICIES as readonly string[]).includes(r.value)
    && r.value !== federal.policy && dateQuarter(r.date) <= start).map(r => r.value as FederalPolicy);
  if (federal.policy !== 'nothing' && sameLaw.length) federal.alsoEnacted = sameLaw;
  if (federal.pending !== undefined) {
    const also = rows.filter(r => r.jurisdiction === 'us' && dateQuarter(r.date) === federal.pendingFrom && r.value !== federal.pending
      && (FEDERAL_POLICIES as readonly string[]).includes(r.value)).map(r => r.value as FederalPolicy);
    if (also.length) federal.pendingAlso = also;
  }
  return { states, federal, lastDecision: {},
    stateShares: est?.stateShares ?? {}, rows: view.politics.rows, ...(poll !== undefined ? { pollOppose: poll } : {}), loadShare,
    localRisk: est?.localRisk ?? { blockPerQuarter: 0, delayPerQuarter: 0, delayQuarters: 0 }, priceRise, blockedMw: {},
    ...(moratoria !== undefined ? { moratoriaShare: moratoria } : {}) };
}

/** Put every pending policy whose quarter has come into effect (start of each forecast quarter). */
export function applyPending(pol: PoliticsState, q: QuarterKey): void {
  for (const j of [...Object.values(pol.states), pol.federal] as { policy: string; since: QuarterKey; pending?: string; pendingFrom?: QuarterKey; changed?: QuarterKey; alsoEnacted?: string[]; pendingAlso?: string[] }[]) {
    if (j.pending === undefined || (j.pendingFrom ?? q) > q) continue;
    if (j.pending !== j.policy) { j.policy = j.pending; j.since = q; j.changed = q; delete j.alsoEnacted; }
    if (j.pendingAlso) j.alsoEnacted = j.pendingAlso;
    delete j.pending; delete j.pendingFrom; delete j.pendingAlso;
  }
}
/** Laws are not revisited within politicsMinGapQuarters of their enactment (legislatures sit in sessions; the same
 *  minimum gap between rules as the export-control government). The first quarter a change can be chosen, if later than q. */
export function lockedUntil(j: { changed?: QuarterKey }, q: QuarterKey, p: EngineParams): QuarterKey | undefined {
  if (j.changed === undefined) return undefined;
  const gap = param(p, 'politicsMinGapQuarters');
  return quartersBetween(j.changed, q) < gap ? addQuarters(j.changed, gap) : undefined;
}
/** The quarter a choice made in `q` takes effect. */
export const nextQuarter = (q: QuarterKey): QuarterKey => addQuarters(q, 1);

/** A state's effective extra cost of building there, as a share (pause = 1: nothing is placed); `st` undefined = a site
 *  with no model state, which only federal rules reach. */
export function policyCost(s: Pick<EngineState, 'politics'>, st: string | undefined, p: EngineParams): number {
  const pol = s.politics;
  if (!pol) return 0;
  const f = pol.federal.policy;
  let cost = (f === 'grid-cost' ? param(p, 'politicsGridCostShare') : 0) + (f === 'pause' ? 1 : 0);
  const sp = st === undefined ? undefined : pol.states[st]?.policy;
  if (sp === 'conditions') cost += param(p, 'politicsConditionsCostShare');
  if (sp === 'pause') cost += 1;
  if (sp === 'loosen') cost -= param(p, 'politicsLoosenCostShare');
  return cost;
}

/** How a request of `mw` in `region` splits over the region's states: MW ∝ load share × max(0, 1 − policy cost),
 *  renormalised. Null when the region has states but every one is closed; [] when it has no model state. */
export function splitRequest(s: Pick<EngineState, 'politics'>, region: string, mw: number, p: EngineParams): { state: string; mw: number }[] | null {
  const shares = s.politics?.stateShares[region] ?? {};
  const states = Object.keys(shares);
  if (states.length === 0) return [];
  const w = states.map(st => shares[st] * Math.max(0, 1 - policyCost(s, st, p)));
  const tot = w.reduce((a, b) => a + b, 0);
  if (tot <= 0) return null;
  return states.map((st, i) => ({ state: st, mw: (mw * w[i]) / tot })).filter(x => x.mw > 0);
}

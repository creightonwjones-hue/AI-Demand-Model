// Data-centre politics state (design 2026-12-19 §5, §6): each model state's and the federal data-centre policy, set at
// the start from enacted policies known at the as-of date and changed later only by the players (politics/players.ts).
// Games mode only.
import type { QuarterKey } from '../../data/schema';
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
  states: Record<string, { policy: Policy; since: QuarterKey; pending?: Policy }>;
  federal: { policy: FederalPolicy; since: QuarterKey; pending?: FederalPolicy };
  /** Each jurisdiction's choice in its latest decision (players fill it). */
  lastDecision: Record<string, Policy | FederalPolicy>;
  /** Each power region's data-centre load split over its model states, known at the as-of date (Python estimate). */
  stateShares: Record<string, Record<string, number>>;
}

const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;
/** When one date enacts several federal policies, the one with a cost effect leads (H.R. 2347: grid costs and permits). */
const FEDERAL_RANK: Record<FederalPolicy, number> = { pause: 4, preempt: 3, 'grid-cost': 2, permitting: 1, nothing: 0 };

/** Starting policies: the latest enacted policy row known at as-of in effect by the start quarter; an enacted row that
 *  starts later is pending (it takes effect the quarter after the start, as a player's choice would). */
export function initPolitics(view: AsOfData, start: QuarterKey): PoliticsState {
  const rows = view.politics.rows.filter(r => r.kind === 'policy');
  const pick = <P extends string>(j: string, allowed: readonly P[], rank: (p: P) => number) => {
    let policy = 'nothing' as P, since = start, pending: P | undefined;
    const mine = rows.filter(r => r.jurisdiction === j && (allowed as readonly string[]).includes(r.value))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a.value as P) - rank(b.value as P)));
    for (const r of mine) {
      const q = dateQuarter(r.date);
      if (q <= start) { policy = r.value as P; since = q; } else if (pending === undefined) pending = r.value as P;
    }
    return { policy, since, ...(pending !== undefined ? { pending } : {}) };
  };
  const states = Object.fromEntries(view.politics.states.map(st => [st, pick<Policy>(st, STATE_POLICIES, () => 0)]));
  const shares = view.politics.states.length ? politicsEstimate(view.estimates, view.asOf).stateShares : {};
  return { states, federal: pick<FederalPolicy>('us', FEDERAL_POLICIES, p => FEDERAL_RANK[p]), lastDecision: {}, stateShares: shares };
}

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

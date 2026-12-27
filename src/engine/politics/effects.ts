// Effects of data-centre politics on building (politics design 2026-12-19 §5.3, §7): policy changes as timeline events,
// the cost of building where conditions apply (entering hyperscaler profit), pauses holding sites that are not yet
// energised, and the local chance that a planned site is blocked or delayed. One path: expected values (the engine has
// no per-path random draws, so the 2,000-run view uses the same expected values).
import { addQuarters } from '../../data/quarters';
import type { QuarterKey } from '../../data/schema';
import type { EngineState } from '../init';
import { param } from '../params';
import type { EngineEvent, EngineParams } from '../types';
import { POLICY_WORDS, STATE_NAMES } from './names';
import { applyPending, policyCost, splitRequest } from './state';

export { STATE_NAMES };

const CONDITIONS_LOCAL_FACTOR = 0.7, QUARTERS_PER_YEAR = 4, MIN_EVENT_MW = 1;
const FLEET = ':fleet';
const isUs = (region: string) => region !== 'rest-of-world';

/** Put pending policies whose quarter has come into effect and report each change as a timeline event. */
export function applyPolicyChanges(s: EngineState): EngineEvent[] {
  const pol = s.politics;
  if (!pol) return [];
  const q = s.grid.quarters[s.q];
  const before = { ...Object.fromEntries(Object.entries(pol.states).map(([k, v]) => [k, v.policy])), us: pol.federal.policy } as Record<string, string>;
  applyPending(pol, q);
  const after = { ...Object.fromEntries(Object.entries(pol.states).map(([k, v]) => [k, v.policy])), us: pol.federal.policy } as Record<string, string>;
  return Object.keys(after).filter(k => after[k] !== before[k]).map(k => ({ quarter: q, entityId: k === 'us' ? 'us-congress' : `state-${k}`,
    kind: 'policy-change' as const, reason: `${k === 'us' ? 'Federal law' : STATE_NAMES[k] ?? k} moves from ${POLICY_WORDS[before[k]]} to ${POLICY_WORDS[after[k]]}.` }));
}

/** The extra cost share of a firm's new data-centre building where it now places requests (Task 3's split, by policy). */
export function firmCostShare(s: EngineState, id: string, p: EngineParams): number {
  if (!s.politics || !s.power) return 0;
  const region = s.power.sites.find(x => x.id === `${id}${FLEET}`)?.region ?? 'us-other';
  if (!isUs(region)) return 0;
  const split = splitRequest(s, region, 1, p);
  if (split === null) return 0; // nothing can be placed there now (every state paused)
  if (split.length === 0) return policyCost(s, undefined, p);
  return split.reduce((t, x) => t + x.mw * policyCost(s, x.state, p), 0);
}

const paused = (s: EngineState, x: { state?: string; region: string }) =>
  (s.politics!.federal.policy === 'pause' && isUs(x.region)) || (x.state !== undefined && s.politics!.states[x.state]?.policy === 'pause');

/** A pause holds every site in the paused state (or the US, for a federal pause) not yet energised by one quarter. */
export function holdPaused(s: EngineState): void {
  if (!s.politics || !s.power) return;
  const q = s.grid.quarters[s.q];
  for (const x of s.power.sites) if (!x.id.endsWith(FLEET) && x.energisedQuarter >= q && paused(s, x)) x.energisedQuarter = addQuarters(x.energisedQuarter, 1);
}

/** Each model state's share of the model's US data-centre MW (sites with a state; others split by their region's shares). */
function stateMwShares(s: EngineState): Record<string, number> {
  const pol = s.politics!, out: Record<string, number> = {};
  let tot = 0;
  for (const x of s.power?.sites ?? []) {
    if (!isUs(x.region)) continue;
    const shares = x.state ? { [x.state]: 1 } : pol.stateShares[x.region] ?? {};
    for (const [st, w] of Object.entries(shares)) if (st in pol.states) { out[st] = (out[st] ?? 0) + x.mw * w; tot += x.mw * w; }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, tot > 0 ? v / tot : 0]));
}

/** How the state's local chance compares with the national rate: density of data centres against the state's usual share,
 *  electricity price rise against the US rise, and policy (conditions 0.7; a pause makes local blocks moot). Centred so a
 *  state with its usual share and the US price rise sits at 1. */
export function localMultiplier(s: EngineState, st: string, p: EngineParams, mwShares = stateMwShares(s)): number {
  const pol = s.politics!;
  const policy = pol.states[st]?.policy;
  if (policy === 'pause' || pol.federal.policy === 'pause') return 0;
  const nat = pol.stateShares['us-other']?.[st] ?? 0;
  const ratio = nat > 0 ? (mwShares[st] ?? 0) / nat : 1;
  const density = Math.max(0, 1 + param(p, 'politicsLocalDensity') * (ratio - 1));
  const price = Math.max(0, 1 + param(p, 'politicsLocalPrice') * ((pol.priceRise[st] ?? 0) - (pol.priceRise.us ?? 0)));
  return density * price * (policy === 'conditions' ? CONDITIONS_LOCAL_FACTOR : 1);
}

/** Quarterly share of a state's planned MW hit by local blocks plus delays. */
export function localRate(s: EngineState, st: string, p: EngineParams, mwShares?: Record<string, number>): number {
  const r = s.politics!.localRisk;
  return Math.min(1, (r.blockPerQuarter + r.delayPerQuarter) * localMultiplier(s, st, p, mwShares));
}

/** Each planned (not yet energised) site in a known state loses the expected blocked MW and moves the expected delayed MW
 *  `delayQuarters` later. Returns one event per firm and kind with at least 1 MW. */
export function localStep(s: EngineState, p: EngineParams): EngineEvent[] {
  const pol = s.politics;
  if (!pol || !s.power) return [];
  const q = s.grid.quarters[s.q];
  const shares = stateMwShares(s);
  const { blockPerQuarter, delayPerQuarter, delayQuarters } = pol.localRisk;
  const hit: Record<string, { block: number; delay: number; states: Set<string> }> = {};
  for (const x of [...s.power.sites]) {
    if (!x.state || !(x.state in pol.states) || x.energisedQuarter <= q || x.id.endsWith(FLEET) || x.mw <= 0 || s.active[x.owner] === false) continue;
    const m = localMultiplier(s, x.state, p, shares);
    const b = Math.min(1, blockPerQuarter * m), d = Math.min(1 - b, delayPerQuarter * m);
    if (b + d <= 0) continue;
    const blocked = x.mw * b, delayed = x.mw * d;
    x.mw -= blocked + delayed;
    pol.blockedMw[x.owner] = (pol.blockedMw[x.owner] ?? 0) + blocked;
    if (delayed > 0) {
      const target = addQuarters(x.energisedQuarter, Math.max(1, Math.round(delayQuarters))) as QuarterKey;
      const id = `${x.id.replace(/:delay\d{4}Q\d$/, '')}:delay${target}`;
      const same = s.power.sites.find(y => y.id === id);
      if (same) same.mw += delayed; else s.power.sites.push({ ...x, id, mw: delayed, energisedQuarter: target });
    }
    const h = (hit[x.owner] ??= { block: 0, delay: 0, states: new Set() });
    h.block += blocked; h.delay += delayed; h.states.add(x.state);
  }
  const out: EngineEvent[] = [];
  for (const [owner, h] of Object.entries(hit)) {
    const where = [...h.states].sort().map(st => STATE_NAMES[st] ?? st).join(', ');
    if (h.block >= MIN_EVENT_MW) out.push({ quarter: q, entityId: owner, kind: 'local-block', reason: `Local opposition blocks about ${Math.round(h.block)} MW of planned data centres (${where}).` });
    if (h.delay >= MIN_EVENT_MW) out.push({ quarter: q, entityId: owner, kind: 'local-delay', reason: `Local opposition delays about ${Math.round(h.delay)} MW of planned data centres by ${Math.round(delayQuarters)} quarters (${where}).` });
  }
  return out;
}

/** The quarter's politics for the canvas (RunResult.politics). */
export function politicsQuarter(s: EngineState, p: EngineParams): import('../types').PoliticsQuarter {
  const pol = s.politics!, q = s.grid.quarters[s.q];
  const shares = stateMwShares(s);
  const firms: Record<string, { state: string; mw: number }[]> = {};
  for (const x of s.power?.sites ?? []) {
    if (!x.state || x.energisedQuarter <= q || x.mw <= 0) continue;
    const list = (firms[x.owner] ??= []), row = list.find(r => r.state === x.state);
    if (row) row.mw += x.mw; else list.push({ state: x.state, mw: x.mw });
  }
  for (const list of Object.values(firms)) list.sort((a, b) => b.mw - a.mw);
  return { quarter: q, ...(pol.held ? { heldGw: pol.held.gw } : {}), federal: { policy: pol.federal.policy, since: pol.federal.since },
    states: Object.fromEntries(Object.entries(pol.states).map(([st, v]) => [st, { policy: v.policy, since: v.since, localChance: localRate(s, st, p, shares) }])), firms };
}

/** Share (0–1) of a firm's planned MW facing a pause, conditions (counted half) or local blocks and delays (a year's rate). */
export function exposure(s: EngineState, id: string, p: EngineParams): number {
  const pol = s.politics;
  if (!pol || !s.power) return 0;
  const q = s.grid.quarters[s.q];
  const shares = stateMwShares(s);
  let total = 0, exposed = 0;
  for (const x of s.power.sites) {
    if (x.owner !== id || x.energisedQuarter <= q || x.id.endsWith(FLEET) || x.mw <= 0) continue;
    total += x.mw;
    if (paused(s, x)) { exposed += x.mw; continue; }
    const st = x.state && x.state in pol.states ? x.state : undefined;
    const cond = st && pol.states[st].policy === 'conditions' ? 0.5 : 0;
    exposed += x.mw * Math.min(1, cond + (st ? localRate(s, st, p, shares) * QUARTERS_PER_YEAR : 0));
  }
  return total > 0 ? Math.min(1, Math.max(0, exposed / total)) : 0;
}

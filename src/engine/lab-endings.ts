// What becomes of an AI lab after it fails (owner decision 2026-12-27). Games mode with theory `labFailure` only.
//
//   shrinks - it goes through bankruptcy and keeps running: loses some customers in the first year, cannot grow until it is
//             out, and drops the compute contracts it does not need (WorldCom 2002-04, Core Scientific 2022-24);
//   bought  - its largest big-tech backer takes it over: most customers stay, and its compute moves from other clouds to the
//             buyer over the time a data centre takes to build. The price paid is not modelled;
//   closes  - it stops serving anyone (Winstar 2002).
//
// Customers are counted, not assumed: each quarter the model first works out what they would have spent with the lab had it not
// failed. What the lab no longer serves is split: `labFailureLostShare` of it is never spent, the rest moves to the healthy labs,
// evenly over `labSwitchQuarters`. So a failure can only lower total AI spending, never raise it. Only labs with sales in the model
// can take customers (Meta's Muse has none); with no healthy lab left, all of it is lost.
import type { Obligation } from './contracts';
import type { EngineState } from './init';
import type { DemandOut } from './layers/demand';
import { param } from './params';
import type { EngineParams } from './types';

export type LabEnding = 'shrinks' | 'bought' | 'closes';
export const LAB_ENDINGS: readonly LabEnding[] = ['shrinks', 'bought', 'closes'];
/** A lab that fails on its own finances: the most common outcome (about 60% of large US bankruptcies reorganise). A second failure closes it. */
export const USUAL_ENDING: LabEnding = 'shrinks';
export interface LabFate {
  ending: LabEnding;
  /** Quarter index it failed in, and its sales that quarter. */
  q: number;
  revenue: number;
  buyer?: string;
  /** Share of its would-be sales it held on leaving bankruptcy, kept from then on. */
  kept?: number;
}

const FIRST_YEAR = 4;
export const fateOf = (s: EngineState, id: string): LabFate | undefined => s.labFates?.[id];
/** Past its failure quarter: the ending is in force from the quarter after. */
const inForce = (s: EngineState, id: string): LabFate | undefined => { const f = fateOf(s, id); return f && s.q > f.q ? f : undefined; };
export const anyLabFailed = (s: EngineState): boolean => Object.values(s.labFates ?? {}).some(f => s.q > f.q);

/** Whether a contract outlives the lab's failure. A lab that keeps running keeps its compute rent, cut to its need (cutContracts). */
export function contractStands(s: EngineState, o: Obligation): boolean {
  if (fateOf(s, o.payee)) return false;
  const f = fateOf(s, o.payer);
  return !f || (o.kind === 'compute-rent' && f.ending !== 'closes');
}

/** Start of a quarter: a lab that keeps running reopens with its old debt wiped out; its lenders lose the loans. */
export function reopenLabs(s: EngineState): void {
  for (const [id, f] of Object.entries(s.labFates ?? {})) {
    if (f.ending === 'closes' || s.q !== f.q + 1 || !s.ledger.sheets[id]) continue;
    s.defaulted[id] = false;
    s.ledger.sheets[id].debt = [];
    for (const x of Object.values(s.ledger.sheets)) x.loansReceivable = x.loansReceivable.filter(a => a.borrowerId !== id);
  }
}

/** What a failed lab still sells this quarter, out of `wouldBe` (its sales had it not failed). */
function stillServed(f: LabFate, now: number, wouldBe: number, p: EngineParams): number {
  if (f.ending === 'closes') return 0;
  const since = now - f.q;
  const stay = 1 - param(p, 'labFailureCustomerLoss') * Math.min(1, since / FIRST_YEAR);
  if (f.ending === 'bought') return wouldBe * stay;
  if (since > param(p, 'labBankruptcyQuarters') && f.kept !== undefined) return wouldBe * f.kept;
  const served = Math.min(wouldBe, f.revenue) * stay; // no growth while in bankruptcy
  f.kept = wouldBe > 0 ? served / wouldBe : stay;
  return served;
}

/** Moves the failed labs' customers in this quarter's demand. Changes `d` in place; does nothing while no lab has failed. */
export function applyLabFates(s: EngineState, d: DemandOut, p: EngineParams): void {
  const factor: Record<string, number> = {};
  let moving = 0;
  for (const lab of Object.keys(d.labRevenue)) {
    const f = inForce(s, lab), wouldBe = d.labRevenue[lab];
    if (!f) continue;
    const served = stillServed(f, s.q, wouldBe, p);
    factor[lab] = s.memory[`fate:served:${lab}`] = wouldBe > 0 ? served / wouldBe : 0;
    moving += (wouldBe - served) * (1 - param(p, 'labFailureLostShare')) * Math.min(1, (s.q - f.q) / param(p, 'labSwitchQuarters'));
  }
  if (Object.keys(factor).length === 0) return;
  const healthy = Object.keys(d.labRevenue).filter(l => !(l in factor) && !s.defaulted[l] && d.labRevenue[l] > 0);
  const base = healthy.reduce((t, l) => t + d.labRevenue[l], 0);
  const before = Object.values(d.labRevenue).reduce((t, x) => t + x, 0);
  for (const l of healthy) factor[l] = 1 + moving / base;
  for (const [lab, k] of Object.entries(factor)) {
    d.labRevenue[lab] *= k;
    if (lab in d.computeNeedUsd) d.computeNeedUsd[lab] *= k;
  }
  if (before > 0) s.memory['fate:market'] = Object.values(d.labRevenue).reduce((t, x) => t + x, 0) / before; // read by tenants.ts
  d.flows = d.flows.flatMap(x => (!(x.to in factor) ? [x] : factor[x.to] > 0 ? [{ ...x, amountUsd: x.amountUsd * factor[x.to] }] : []));
}

/** A failed lab pays only for the contracted compute it can use this quarter (a bankruptcy court lets it drop the rest), less what
 *  has moved to its buyer. */
export function cutContracts(s: EngineState, d: DemandOut, p: EngineParams): void {
  const quarter = s.grid.quarters[s.q];
  for (const lab of Object.keys(s.labFates ?? {})) {
    if (!inForce(s, lab)) continue;
    const due = s.obligations.filter(o => o.payer === lab && o.quarter === quarter && o.kind === 'compute-rent');
    const total = due.reduce((t, o) => t + o.amountUsd, 0), need = d.computeNeedUsd[lab] ?? 0;
    if (total > need) for (const o of due) o.amountUsd *= need / total;
    const moved = movedToBuyer(s, lab, p);
    if (moved) for (const o of due) if (o.payee !== moved.buyer) o.amountUsd *= 1 - moved.share;
  }
}

/** Share of a bought lab's compute that has moved to its buyer: evenly over the time a data centre takes to build. */
export function movedToBuyer(s: EngineState, lab: string, p: EngineParams): { buyer: string; share: number } | undefined {
  const f = inForce(s, lab);
  if (f?.ending !== 'bought' || !f.buyer || s.defaulted[f.buyer]) return undefined;
  return { buyer: f.buyer, share: Math.min(1, (s.q - f.q) / param(p, 'buildingLeadQuarters')) };
}

/** Splits a lab's compute need not under contract (`left`) into what its buyer hosts and what is rented on the open market.
 *  `elsewhere`: contracted rent still paid to other clouds this quarter, after the moved part was taken out (cutContracts). */
export function splitOpenNeed(moved: { share: number } | undefined, left: number, elsewhere: number): { buyer: number; open: number } {
  if (!moved) return { buyer: 0, open: left };
  if (moved.share >= 1) return { buyer: left, open: 0 };
  const neverContracted = Math.max(0, left - elsewhere * moved.share / (1 - moved.share));
  const open = neverContracted * (1 - moved.share);
  return { buyer: left - open, open };
}

/** Part of a lab's open compute need that clouds would race to build for. The chips a failed lab used already exist, so for one only
 *  its need beyond the level it failed at counts. */
export function upForGrabs(s: EngineState, lab: string, need: number, open: number, p: EngineParams): number {
  const f = inForce(s, lab);
  return f ? Math.min(open, Math.max(0, need - f.revenue * param(p, 'computeCostShare'))) : open;
}

/**
 * Growth a cloud may read into its rent once a lab has failed. Rent that moves between clouds is not new demand: the chips the
 * failed lab used are still there. So a cloud learns no more growth than all labs' compute need shows, and none while that need is
 * below its earlier peak. Call once a quarter with the total need; returns the cap (Infinity while no lab has failed).
 */
export function growthCap(s: EngineState, needAll: number): number {
  const m = s.memory, last = m['need:last'], peak = m['need:peak'] ?? 0;
  m['need:last'] = needAll;
  m['need:peak'] = Math.max(peak, needAll);
  if (!anyLabFailed(s) || !(last > 0)) return Infinity;
  return needAll <= peak ? Math.min(0, needAll / last - 1) : needAll / peak - 1;
}

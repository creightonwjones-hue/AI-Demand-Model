// AI labs and their commitments (spec §8.4): when a lab cannot cover this quarter's commitments, it plays a small
// sequential game per commitment — pay, delay, renegotiate (offer 60%) or walk away; the counterparty accepts,
// enforces or counters at 80%; after a counter the lab accepts or walks. Payoffs come from the contract's own terms:
// enforcement recovers the remaining hard minimum (up to what the lab can pay) only where take-or-pay or
// hell-or-high-water applies; the counterparty's re-letting loss grows with how much of its capacity was built for
// this tenant (hold-up). Solved by backward induction with quantal choice.
import { obligationKey } from '../contracts';
import { makeRecord } from '../decisions';
import { solveTree, type GameNode } from '../games';
import type { EngineState } from '../init';
import { fateOf } from '../lab-endings';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';

const COMMITMENT_KINDS = new Set(['compute-rent', 'chip-purchase']);
const OFFER = 0.6;
const COUNTER = 0.8;

export type Outcome = { action: 'pay' | 'delay' | 'renegotiate' | 'walk'; share: number };

export interface CommitmentInput {
  lab: string;
  counterparty: string;
  /** This quarter's payment. */
  amountNow: number;
  /** Scheduled payments after this quarter. */
  remaining: number;
  /** Remaining hard-minimum amount (undefined when the deal has no hard minimum). */
  hardMinimumRemaining?: number;
  /** Take-or-pay or hell-or-high-water: 'yes' if either is, 'no' if both are not, else 'unknown'. */
  enforceable: 'yes' | 'no' | 'unknown';
  termsHidden: boolean;
  /** What a court could reach: cash plus revenue over the decision horizon. */
  labAssets: number;
  /** Share of the counterparty's contracted capacity built for this tenant (0–1). */
  specificity: number;
  /** Share of the lab's remaining compute commitments its own compute need covers (0–1). Compute it needs must be
   *  rented elsewhere if it walks, so only the excess (1 − needCovered) is saved. */
  needCovered: number;
  /** Share of this quarter's dues the lab is short of (0–1); emergency funding costs apply to that part only. */
  shortShare: number;
}

/** The solved game, the outcome along the most likely path, and the assumption made for missing terms. */
export function commitmentGame(x: CommitmentInput, p: EngineParams, _th: Theories): { tree: GameNode; outcome: Outcome; assumption?: string } {
  const a = x.amountNow, T = x.amountNow + x.remaining;
  const c = 1 + param(p, 'distressFundingCost') * Math.max(0, Math.min(1, x.shortShare));
  const phi = Math.max(0, Math.min(1, x.needCovered));
  const d = param(p, 'delayPenaltyRate');
  const rep = param(p, 'reputationCost');
  // Compute the lab still needs after walking or cutting a contract is rented elsewhere at the same price.
  const replace = (k: number) => Math.max(0, phi - k) * T;
  const factor = x.enforceable === 'yes' ? 1 : x.enforceable === 'unknown' ? 0.5 : 0;
  const E = factor * param(p, 'recoveryRate') * Math.min(x.hardMinimumRemaining ?? 0, Math.max(0, x.labAssets));
  const relet = T * (1 - Math.max(0, Math.min(1, x.specificity)));
  const L = x.lab, C = x.counterparty;
  const pay = (k: number) => ({ [L]: -k * (a * c + x.remaining) - replace(k) - rep * (1 - k) * T, [C]: k * T });
  const enforced = { [L]: -E * c - replace(0) - rep * T, [C]: E + relet };
  let assumption: string | undefined;
  if (x.hardMinimumRemaining === undefined) assumption = 'No hard minimum disclosed: assumed enforcement recovers nothing';
  else if (x.termsHidden || x.enforceable === 'unknown') assumption = 'Take-or-pay terms not public: assumed half of the remaining hard minimum is enforceable';
  // After a counter-offer the lab answers it: accept 80%, or walk away (then the counterparty enforces what it can).
  const counter = (id: string): GameNode => ({ id, mover: L, label: 'Counter (80%)', children: [
    { id: `${id}-accept`, label: 'Accept', payoffs: pay(COUNTER) },
    { id: `${id}-walk`, label: 'Walk away', payoffs: enforced, ...(assumption ? { note: assumption } : {}) },
  ] });
  const enforce = (id: string): GameNode => ({ id, label: 'Enforce', payoffs: enforced, ...(assumption ? { note: assumption } : {}) });
  const tree: GameNode = { id: 'lab', mover: L, label: 'Commitment due', children: [
    { id: 'pay', label: 'Pay', payoffs: pay(1) },
    { id: 'delay', mover: C, label: 'Delay', children: [
      { id: 'delay-accept', label: 'Accept', payoffs: { [L]: -(a * (1 + d) + x.remaining) - rep * a, [C]: a * (1 + d) + x.remaining } },
      enforce('delay-enforce'),
    ] },
    { id: 'reneg', mover: C, label: 'Renegotiate (60%)', children: [
      { id: 'reneg-accept', label: 'Accept', payoffs: pay(OFFER) }, enforce('reneg-enforce'), counter('reneg-counter'),
    ] },
    { id: 'walk', mover: C, label: 'Walk away', children: [
      { id: 'walk-accept', label: 'Accept', payoffs: { [L]: -replace(0) - rep * T, [C]: relet } }, enforce('walk-enforce'), counter('walk-counter'),
    ] },
  ] };
  // Scaled by the contract's size, so the stakes of each move are judged against what is at stake.
  const solved = solveTree(tree, param(p, 'lambdaLab'), Math.max(T, 1));
  return { tree: solved, outcome: outcomeOf(solved, E, T), ...(assumption ? { assumption } : {}) };
}

/** Follows the chosen path to the schedule change it implies. Enforcement spreads the recovery over the schedule. */
function outcomeOf(t: GameNode, E: number, T: number): Outcome {
  const path: string[] = [];
  for (let n: GameNode | undefined = t; n; n = n.children?.find(k => k.chosen)) path.push(n.id);
  const leaf = path[path.length - 1];
  const enforcedShare = T > 0 ? Math.min(1, E / T) : 0;
  if (leaf === 'pay') return { action: 'pay', share: 1 };
  if (leaf === 'delay-accept') return { action: 'delay', share: 1 };
  if (leaf === 'reneg-accept') return { action: 'renegotiate', share: OFFER };
  if (leaf.endsWith('counter-accept')) return { action: 'renegotiate', share: COUNTER };
  if (leaf === 'walk-accept') return { action: 'walk', share: 0 };
  return enforcedShare > 0 ? { action: 'renegotiate', share: enforcedShare } : { action: 'walk', share: 0 };
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

/** Labs: one summary line when commitments are covered, else one game tree per commitment due this quarter. */
export function decideLabs(s: EngineState, _c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const quarter = s.grid.quarters[s.q];
  const H = param(p, 'decisionHorizonQuarters');
  const out: DecisionRecord[] = [];
  for (const lab of Object.keys(s.market.labShares)) {
    if (s.active[lab] === false || s.defaulted[lab] || fateOf(s, lab)) continue; // a failed lab's contracts are settled in court
    const due = s.obligations.filter(o => o.payer === lab && o.quarter === quarter && COMMITMENT_KINDS.has(o.kind) && o.amountUsd > 0);
    if (due.length === 0) continue;
    const dues = due.reduce((t, o) => t + o.amountUsd, 0);
    const cash = Math.max(0, s.ledger.sheets[lab]?.cash ?? 0);
    const revenue = s.memory[`rev:${lab}`] ?? 0;
    const raised = s.plan.equityRaised[lab] ?? 0;
    const available = cash + raised + revenue * (1 - param(p, 'labOperatingCostRatio'));
    if (dues <= available) {
      out.push({ quarter, playerId: lab, game: 'game-tree', question: 'Pay this quarter\'s commitments?',
        options: [{ label: 'Pay', utility: 0, parts: {}, prob: 1 }], chosen: 0,
        reason: `Pays ${fmtB(dues)} of commitments due; ${fmtB(available)} of cash and operating cash flow available` });
      continue;
    }
    // How much of all its remaining compute commitments the lab's own need would use (rent × compute share per quarter).
    const commitments = s.obligations.filter(o => o.payer === lab && o.quarter >= quarter && COMMITMENT_KINDS.has(o.kind));
    const committed = commitments.reduce((t, o) => t + o.amountUsd, 0);
    const quarters = new Set(commitments.map(o => o.quarter)).size;
    const needCovered = committed > 0 ? Math.min(1, (revenue * param(p, 'computeCostShare') * quarters) / committed) : 1;
    // One shared cash gap: commitments are played largest first, and once what has been delayed, cut or walked away
    // from covers the gap, the rest are paid.
    let gap = dues - available;
    // One pass over the schedule: remaining payments per commitment and contracted inflows per counterparty.
    const remainingByKey = new Map<string, number>(), inflowsByPayee = new Map<string, number>();
    for (const x of s.obligations) {
      if (x.quarter < quarter) continue;
      inflowsByPayee.set(x.payee, (inflowsByPayee.get(x.payee) ?? 0) + x.amountUsd);
      if (x.quarter > quarter) { const k = obligationKey(x); remainingByKey.set(k, (remainingByKey.get(k) ?? 0) + x.amountUsd); }
    }
    for (const o of [...due].sort((x, y) => y.amountUsd - x.amountUsd)) {
      const key = obligationKey(o);
      if (gap <= 0) { s.plan.commitment[key] = 'pay'; continue; }
      const shortShare = Math.min(1, gap / o.amountUsd);
      const remaining = remainingByKey.get(key) ?? 0;
      const deal = s.deals[o.dealId];
      const tp = deal?.terms.takeOrPay, hh = deal?.terms.hellOrHighWater;
      const enforceable = tp === 'yes' || hh === 'yes' ? 'yes' : tp === 'no' && hh === 'no' ? 'no' : 'unknown';
      const inflows = inflowsByPayee.get(o.payee) ?? 0;
      const g = commitmentGame({ lab, counterparty: o.payee, amountNow: o.amountUsd, remaining, enforceable,
        termsHidden: !!deal?.termsHidden, labAssets: cash + revenue * H,
        specificity: inflows > 0 ? (o.amountUsd + remaining) / inflows : 1, needCovered, shortShare,
        ...(deal?.values.hardMinimumUsd !== undefined ? { hardMinimumRemaining: o.amountUsd + remaining } : {}) }, p, th);
      s.plan.commitment[key] = g.outcome.action;
      s.plan.commitmentShare[key] = g.outcome.share;
      // Cash this outcome frees this quarter: all of the payment for a delay or walk, the cut part for a renegotiation.
      gap -= g.outcome.action === 'pay' ? 0 : o.amountUsd * (g.outcome.action === 'renegotiate' ? 1 - g.outcome.share : 1);
      const kids = g.tree.children!;
      const chosenKid = kids.findIndex(k => k.chosen);
      const rec = makeRecord({ quarter, playerId: lab, game: 'game-tree', lambda: param(p, 'lambdaLab'), tree: g.tree,
        question: `What to do about ${fmtB(o.amountUsd)} due to ${o.payee}?`,
        options: kids.map(k => ({ label: k.label, utility: k.payoffs?.[lab] ?? 0, parts: { counterparty: k.payoffs?.[o.payee] ?? 0 } })),
        reason: () => `${kids[chosenKid].label}: ${fmtB(dues - available)} short of ${fmtB(dues)} due`
          + (g.outcome.action === 'renegotiate' ? `; settles at ${Math.round(g.outcome.share * 100)}% of the remaining ${fmtB(o.amountUsd + remaining)}` : '')
          + (g.assumption ? ` (${g.assumption})` : '') });
      rec.chosen = chosenKid; // the backward-induction path, not a re-solve of the first-level payoffs
      out.push(rec);
    }
  }
  return out;
}

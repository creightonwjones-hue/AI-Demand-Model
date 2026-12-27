// NVIDIA (spec §8.4): pricing, allocation of scarce supply, guarantees and customer investments.
// - Pricing (Cournot / Lerner): margin = NVIDIA's share of accelerator spend ÷ demand elasticity. The elasticity is
//   fitted so the share at the start reproduces NVIDIA's average 2023–2026 reported gross margin (known at asOf). Price
//   moves with the margin at a fixed unit cost, plus a scarcity premium after a supply-bound quarter.
// - Allocation when supply binds: buyers are served in proportion to their orders, with NVIDIA-linked customers
//   (equity stakes, guarantees) weighted up.
// - Guarantees (repeated game): when a guaranteed party defaults, NVIDIA honours the call if it costs less than the
//   discounted value of the trust that protects its future orders; contesting cuts its share for a year.
// - Customer investments (Stackelberg leader): NVIDIA buys a stake in the customer most short of funds when the chip
//   orders the money unlocks are worth more than the stake.
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import { argmaxIndex, quantal } from '../games';
import type { EngineState } from '../init';
import { CASH_FUNDED, CLOUDS, DEBT_FUNDED } from '../layers/clouds';
import { param } from '../params';
import { marginAt, stepPriceCycle } from '../price-cycle';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import { CUSTOM_PARTNER, type Option } from './hyperscalers';

export const INVESTMENT_OPTIONS = [0, 5e9, 10e9, 20e9] as const;
const NVIDIA = 'nvidia';
const PCT = 100;
const QUARTERS_PER_YEAR = 4;
const TRUST_QUARTERS = 4;
const MIN_MARGIN = 0.05;
const MAX_MARGIN = 0.95;

/** NVIDIA's share of accelerator spend given the hyperscalers' own-chip shares (opening share when none is planned). */
export function nvidiaShare(s: EngineState, p: EngineParams): number {
  const own = CASH_FUNDED.map(c => s.plan.customShare[c] ?? (Object.hasOwn(CUSTOM_PARTNER, c) ? param(p, 'customChipShareOfBudget') : 0));
  return param(p, 'nvidiaShareOfAccelerators') * (s.plan.nvidia.trust ?? 1) * (1 - own.reduce((a, b) => a + b, 0) / own.length);
}

function openingShare(p: EngineParams): number {
  const own = CASH_FUNDED.map(c => (Object.hasOwn(CUSTOM_PARTNER, c) ? param(p, 'customChipShareOfBudget') : 0));
  return param(p, 'nvidiaShareOfAccelerators') * (1 - own.reduce((a, b) => a + b, 0) / own.length);
}

/** Honour a called guarantee or contest it: honour costs the call; contesting costs the discounted trust it protects
 *  (δ/(1−δ) × a year of orders × margin × trustLoss, δ = 1/(1 + cost of capital)). */
export function guaranteeGame(cost: number, annualOrders: number, margin: number, ratePct: number, p: EngineParams):
  { choice: 'honour' | 'contest'; options: Option[] } {
  const delta = 1 / (1 + ratePct / PCT);
  const trustValue = (delta / (1 - delta)) * annualOrders * margin * param(p, 'trustLoss');
  const options: Option[] = [
    { label: 'Honour', utility: -cost, parts: { cost: -cost } },
    { label: 'Contest', utility: -trustValue, parts: { lostTrust: -trustValue } },
  ];
  const probs = quantal(options.map(o => o.utility), param(p, 'lambdaNvidia'), Math.max(cost, trustValue, 1));
  return { choice: argmaxIndex(probs) === 0 ? 'honour' : 'contest', options };
}

/** Stake options in a funding-short customer: the stake unlocks up to investmentLeverage × its size of capex (capped by
 *  the customer's unfunded capex over the horizon), of which NVIDIA earns its chip share at its margin. */
export function investmentOptions(unfundedPerQuarter: number, margin: number, share: number, p: EngineParams): Option[] {
  const H = param(p, 'decisionHorizonQuarters');
  return INVESTMENT_OPTIONS.map(I => {
    const unlocked = Math.min(I * param(p, 'investmentLeverage'), Math.max(0, unfundedPerQuarter) * H);
    const orders = unlocked * param(p, 'chipShareOfAiCapex') * share * margin;
    return { label: I === 0 ? 'No stake' : `$${I / 1e9}B stake`, utility: orders - I, parts: { orderValue: orders, stake: -I } };
  });
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export function decideNvidia(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  if (s.defaulted[NVIDIA]) return [];
  const quarter = s.grid.quarters[s.q];
  const nv = s.plan.nvidia;
  const out: DecisionRecord[] = [];

  // Trust lost to a contested guarantee wears off after a year.
  const left = s.memory['nv:trustLeft'] ?? 0;
  nv.trust = left > 0 ? 1 - param(p, 'trustLoss') : 1;
  if (left > 0) s.memory['nv:trustLeft'] = left - 1;

  // 1. Pricing.
  const bound = s.memory['chips:bound'] === 1;
  const anchor = s.memory['nv:meanMargin'];
  const share = nvidiaShare(s, p);
  if (theoryOn(th, 'cournotPricing') && anchor !== undefined) {
    const elasticity = openingShare(p) / anchor;
    const margin = Math.min(MAX_MARGIN, Math.max(MIN_MARGIN, share / elasticity));
    const scarcity = bound ? 1 + param(p, 'scarcityPremium') : 1;
    nv.margin = margin;
    nv.priceIndex = ((1 - anchor) / (1 - margin)) * scarcity;
    out.push({ quarter, playerId: NVIDIA, game: 'policy', question: 'What price to charge?', chosen: 0,
      options: [{ label: `Price index ${nv.priceIndex.toFixed(3)}`, utility: margin, prob: 1,
        parts: { share, elasticity, margin, scarcityPremium: scarcity - 1 } }],
      reason: `Gross margin ${(margin * 100).toFixed(1)}% = ${(share * 100).toFixed(0)}% share of accelerator spend ÷ demand elasticity ${elasticity.toFixed(2)}`
        + (bound ? `; ${(param(p, 'scarcityPremium') * 100).toFixed(0)}% scarcity premium after a supply-bound quarter` : '') });
  } else { delete nv.margin; nv.priceIndex = 1; }
  const cycle = stepPriceCycle(s, p);
  nv.priceLevel = cycle?.level ?? 1;
  nv.writeOff = cycle?.writeOff ?? 0;
  if (cycle && cycle.level * cycle.held < 1) {
    nv.priceIndex *= cycle.level * cycle.held;
    nv.margin = Math.max(MIN_MARGIN, marginAt(nv.margin ?? param(p, 'nvidiaGrossMargin'), cycle.level));
    out.push({ quarter, playerId: NVIDIA, game: 'policy', question: 'Can prices keep rising?', chosen: 0,
      options: [{ label: cycle.level < 0.995 ? `Cut ${((1 - cycle.level) * 100).toFixed(0)}%` : 'Hold', utility: nv.margin, prob: 1, parts: { level: cycle.level, writeOff: cycle.writeOff } }],
      reason: `Sales are below their record, so prices stop rising and sit ${((1 - cycle.level) * 100).toFixed(0)}% under the boom level; gross margin ${(nv.margin * 100).toFixed(0)}%`
        + (cycle.writeOff > 1e8 ? `, and $${(cycle.writeOff / 1e9).toFixed(1)}B of unsold stock is written off` : '') });
  }
  const margin = nv.margin ?? param(p, 'nvidiaGrossMargin');

  // 2. Allocation of scarce supply.
  nv.allocation = {};
  if (bound) {
    for (const cloud of CLOUDS) if (s.active[cloud] !== false && !s.defaulted[cloud])
      nv.allocation[cloud] = 1 + (s.nvidiaLinked.includes(cloud) ? param(p, 'relationshipWeight') : 0);
    out.push({ quarter, playerId: NVIDIA, game: 'policy', question: 'Who gets scarce chips?', chosen: 0,
      options: [{ label: 'Linked customers first', utility: param(p, 'relationshipWeight'), parts: nv.allocation, prob: 1 }],
      reason: `Supply-bound: orders filled in proportion to size, NVIDIA-linked customers weighted ${(1 + param(p, 'relationshipWeight')).toFixed(2)}×` });
  }

  // 3. Guarantees called by a defaulted guaranteed party.
  const annualOrders = (s.memory['nv:dc'] ?? 0) * QUARTERS_PER_YEAR;
  const ratePct = c.riskFree.values[s.q] + param(p, 'equityCostOverRiskFree');
  for (const d of Object.values(s.deals)) {
    if (!d.guarantors.includes(NVIDIA) || d.statusAsOf === 'cancelled' || d.statusAsOf === 'replaced') continue;
    if (!d.payers.some(x => s.defaulted[x]) || d.payees.length === 0) continue;
    const cap = d.values.ceilingUsd ?? d.values.hardMinimumUsd ?? d.values.conditionalUsd ?? d.values.estimateUsd ?? 0;
    const used = s.memory[`guar:used:${d.id}`] ?? 0;
    const call = Math.min(Math.max(0, cap - used), cap / param(p, 'defaultContractQuarters'));
    if (call <= 0) continue;
    const g = guaranteeGame(call, annualOrders, margin, ratePct, p);
    nv.guarantees[d.id] = g.choice;
    nv.guaranteePayments.push({ dealId: d.id, payee: d.payees[0], usd: call });
    if (g.choice === 'honour') s.memory[`guar:used:${d.id}`] = used + call;
    else s.memory['nv:trustLeft'] = TRUST_QUARTERS;
    out.push(makeRecord({ quarter, playerId: NVIDIA, game: 'repeated', lambda: param(p, 'lambdaNvidia'), scale: Math.max(call, 1),
      options: g.options, question: `Honour the ${d.name} guarantee?`,
      reason: o => `${o.label}: a ${fmtB(call)} call against ${fmtB(-g.options[1].utility)} of future trust (a year of orders ${fmtB(annualOrders)} at ${(margin * 100).toFixed(0)}% margin)` }));
  }

  // 4. A stake in the debt-funded customer most short of funds (cash-funded hyperscalers fund capex from operations and
  // are not stake candidates, whatever their unfunded-capex memory says).
  const short = DEBT_FUNDED.filter(x => s.active[x] !== false && !s.defaulted[x])
    .map(x => [x, s.memory[`unfunded:${x}`] ?? 0] as const).sort((a, b) => b[1] - a[1])[0];
  if (short && short[1] > 0) {
    const rec = makeRecord({ quarter, playerId: NVIDIA, game: 'payoff-table', lambda: param(p, 'lambdaNvidia'),
      options: investmentOptions(short[1], margin, share, p), question: `Invest in ${short[0]}?`,
      reason: o => `${o.label} in ${short[0]}: it is ${fmtB(short[1])} a quarter short of the capex it wants; the orders a stake unlocks are worth ${fmtB(o.parts.orderValue ?? 0)}` });
    const I = INVESTMENT_OPTIONS[rec.chosen];
    if (I > 0) nv.investments.push({ customer: short[0], usd: I });
    out.push(compactRecord(rec, false));
  }
  return out;
}

// Venture capital (spec §8.4, owner decision 2026-11-28): a lab whose cash runway falls below the target raises a
// round; VCs fund or pass by quantal choice on the lab's revenue growth (expected-return proxy), herding on the share
// of recent rounds funded (information cascades) and market fear (VIX). A funded round is paid venture-capital → lab.
import { fundingFrozen } from '../bust';
import { fateOf } from '../lab-endings';
import { makeRecord, theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import type { Option } from './hyperscalers';

const SHARE_KEY = 'vc:fundedShare';
/** Weight of the latest round in the running share of rounds funded (about a year of rounds). */
const SHARE_UPDATE = 0.25;
const NEUTRAL_SHARE = 0.5;

export interface VcInput { revenueGrowth: number; fundedShare: number; vix: number }

export function vcOptions(x: VcInput, p: EngineParams, th: Theories): Option[] {
  const growth = x.revenueGrowth - param(p, 'vcRequiredGrowth');
  const herding = theoryOn(th, 'herding') * param(p, 'herdingWeight') * x.fundedShare;
  const sentiment = -param(p, 'sentimentWeight') * x.vix;
  return [
    { label: 'Fund', utility: growth + herding + sentiment, parts: { growth, herding, sentiment } },
    { label: 'Pass', utility: 0, parts: {} },
  ];
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export function decideVCs(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const quarter = s.grid.quarters[s.q];
  const out: DecisionRecord[] = [];
  const target = param(p, 'runwayTargetQuarters');
  for (const lab of Object.keys(s.market.labShares)) {
    if (s.active[lab] === false || s.defaulted[lab]) continue;
    const rev = s.memory[`rev:${lab}`] ?? 0, prev = s.memory[`rev-1:${lab}`];
    // After a failure the lab pays only for compute it needs (lab-endings.ts), so its old contracts are not a reason to raise money.
    const dues = fateOf(s, lab) ? 0 : s.obligations.filter(o => o.payer === lab && o.quarter === quarter && o.kind !== 'loan-draw').reduce((t, o) => t + o.amountUsd, 0);
    const burn = Math.max(0, Math.max(dues, rev * param(p, 'computeCostShare')) + rev * param(p, 'labOperatingCostRatio') - rev);
    const cash = Math.max(0, s.ledger.sheets[lab]?.cash ?? 0);
    if (burn <= 0 || cash / burn >= target || fundingFrozen(s)) continue;
    const ask = burn * target - cash;
    const x: VcInput = { revenueGrowth: prev && prev > 0 ? rev / prev - 1 : 0, fundedShare: s.memory[SHARE_KEY] ?? NEUTRAL_SHARE, vix: c.equitySentiment.values[s.q] };
    // Utilities are growth rates (fixed unit 1), so a bigger edge means a likelier round.
    const rec = makeRecord({ quarter, playerId: 'venture-capital', game: 'payoff-table', lambda: param(p, 'lambdaVC'), scale: 1,
      options: vcOptions(x, p, th), question: `Fund ${lab}'s ${fmtB(ask)} round?`,
      reason: o => `${o.label} ${lab}: revenue growth ${(x.revenueGrowth * 100).toFixed(1)}% a quarter, ${Math.round(x.fundedShare * 100)}% of recent rounds funded, VIX ${x.vix.toFixed(0)}` });
    const funded = rec.chosen === 0;
    if (funded) s.plan.equityRaised[lab] = (s.plan.equityRaised[lab] ?? 0) + ask;
    s.memory[SHARE_KEY] = (1 - SHARE_UPDATE) * x.fundedShare + SHARE_UPDATE * (funded ? 1 : 0);
    out.push(rec);
  }
  return out;
}

// Demand layer (spec §8.2): end-customer AI spend → segments → labs, with price elasticity, export policy,
// a labour-substitution ceiling and deterministic lab-share drift. Mutates s.market.labShares.
import type { EngineState } from '../init';
import { logitShares, selfHostComputePerDollar } from '../players/lab-competition';
import { param } from '../params';
import type { Conditions, EngineParams, Flow } from '../types';

export type Segment = 'consumer' | 'enterprise' | 'sovereign' | 'china' | 'physicalAi';

export interface DemandOut {
  spendBySegment: Record<Segment, number>;
  labRevenue: Record<string, number>;
  computeNeedUsd: Record<string, number>; // per lab
  physicalAiSpend: number;
  ceilingBound: boolean;
  flows: Flow[];
}

/** Entity that pays for each segment's spend. */
export const SEGMENT_PAYER: Record<Segment, string> = {
  consumer: 'ai-customers-consumer',
  enterprise: 'ai-customers-enterprise',
  sovereign: 'sovereign-international',
  china: 'china-market',
  physicalAi: 'physical-ai-buyers',
};
const PHYSICAL_AI_SELLER = 'nvidia';
const QUARTERS_PER_YEAR = 4;
const LAB_LABEL = 'Subscriptions & API';
const PHYSICAL_LABEL = 'Physical AI chips';

/** Move every lab's share a fraction `drift` toward the current leader taking it all (deterministic in phase 2). */
function driftShares(shares: Record<string, number>, drift: number): void {
  const labs = Object.keys(shares);
  if (labs.length === 0) return;
  const leader = labs.reduce((a, b) => (shares[b] > shares[a] ? b : a));
  for (const lab of labs) shares[lab] = (1 - drift) * shares[lab] + (lab === leader ? drift : 0);
}

export function stepDemand(s: EngineState, c: Conditions, p: EngineParams): DemandOut {
  const qi = s.q;
  const quarter = s.grid.quarters[qi];
  const at = (id: keyof Conditions) => c[id].values[qi];

  const eps = at('priceElasticity');
  const priceFactor = Math.pow(at('tokenPrice') / param(p, 'tokenPriceBase'), 1 - eps);
  const quarterly = (at('aiSpend') / QUARTERS_PER_YEAR) * priceFactor;

  const raw: Record<Segment, number> = {
    consumer: quarterly * param(p, 'segmentShareConsumer'),
    enterprise: quarterly * param(p, 'segmentShareEnterprise'),
    sovereign: quarterly * param(p, 'segmentShareSovereign'),
    // Games mode: the US government's export rule (players/government.ts); rules mode: the condition.
    china: quarterly * param(p, 'segmentShareChina') * (Number.isFinite(s.plan.exportRegime) ? s.plan.exportRegime : at('exportRegime')),
    physicalAi: quarterly * param(p, 'segmentSharePhysicalAi') * at('physicalAiGrowth'),
  };
  // Shares are normalised so they always sum to one (they are separate calibrated params).
  const shareSum = ['Consumer', 'Enterprise', 'Sovereign', 'China', 'PhysicalAi']
    .reduce((a, k) => a + param(p, `segmentShare${k}`), 0);
  for (const k of Object.keys(raw) as Segment[]) raw[k] /= shareSum;

  const ceiling = (at('labourSubstitution') * param(p, 'aiAddressableWageBillUsd')) / QUARTERS_PER_YEAR;
  const uncapped = Object.values(raw).reduce((a, b) => a + b, 0);
  const ceilingBound = uncapped > ceiling;
  const scale = ceilingBound ? ceiling / uncapped : 1;
  const spendBySegment = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v * scale])) as Record<Segment, number>;

  const comp = s.plan.labCompetition ? s.market.competition : undefined;
  if (comp) return competitionDemand(s, c, p, spendBySegment, ceilingBound, comp);
  driftShares(s.market.labShares, param(p, 'labShareDrift'));

  const labRevenue: Record<string, number> = {};
  const computeNeedUsd: Record<string, number> = {};
  const flows: Flow[] = [];
  const costShare = param(p, 'computeCostShare');
  for (const [lab, share] of Object.entries(s.market.labShares)) {
    labRevenue[lab] = 0;
    for (const seg of ['consumer', 'enterprise', 'sovereign', 'china'] as const) {
      const amount = spendBySegment[seg] * share;
      if (amount <= 0) continue;
      labRevenue[lab] += amount;
      flows.push({ quarter, from: SEGMENT_PAYER[seg], to: lab, amountUsd: amount, kind: 'customer-spend', label: LAB_LABEL });
    }
    computeNeedUsd[lab] = labRevenue[lab] * costShare;
  }
  const physicalAiSpend = spendBySegment.physicalAi;
  if (physicalAiSpend > 0)
    flows.push({ quarter, from: SEGMENT_PAYER.physicalAi, to: PHYSICAL_AI_SELLER, amountUsd: physicalAiSpend, kind: 'customer-spend', label: PHYSICAL_LABEL });

  return { spendBySegment, labRevenue, computeNeedUsd, physicalAiSpend, ceilingBound, flows };
}

const BUSINESS: readonly Segment[] = ['enterprise', 'sovereign', 'china'];

/**
 * Games mode with lab competition (players/lab-competition.ts): labs without quality data keep their share of every
 * segment; the rest is split by the logit — over labs only for consumers, over labs plus open models for businesses.
 * A lab's compute need is its inference (consumer and business compute shares) plus the training it chose. Business
 * work on open models is self-hosted: the business segment's payer rents the compute from the clouds.
 */
function competitionDemand(s: EngineState, c: Conditions, p: EngineParams, spendBySegment: Record<Segment, number>,
  ceilingBound: boolean, comp: NonNullable<EngineState['market']['competition']>): DemandOut {
  const quarter = s.grid.quarters[s.q];
  const betaQ = param(p, 'betaQuality');
  const fixed = Object.keys(s.market.labShares).filter(l => !comp.labs.includes(l));
  const fixedMass = fixed.reduce((t, l) => t + s.market.labShares[l], 0);
  const cons = logitShares(comp, betaQ, false), biz = logitShares(comp, betaQ, true);
  const share = (lab: string, seg: Segment) => (comp.labs.includes(lab) ? (1 - fixedMass) * (seg === 'consumer' ? cons : biz)[lab] : s.market.labShares[lab]);
  const labRevenue: Record<string, number> = {};
  const computeNeedUsd: Record<string, number> = {};
  const flows: Flow[] = [];
  for (const lab of Object.keys(s.market.labShares)) {
    let consRev = 0, bizRev = 0;
    for (const seg of ['consumer', ...BUSINESS] as const) {
      const amount = spendBySegment[seg] * share(lab, seg);
      if (amount <= 0) continue;
      if (seg === 'consumer') consRev += amount; else bizRev += amount;
      flows.push({ quarter, from: SEGMENT_PAYER[seg], to: lab, amountUsd: amount, kind: 'customer-spend', label: LAB_LABEL });
    }
    labRevenue[lab] = consRev + bizRev;
    computeNeedUsd[lab] = comp.labs.includes(lab)
      ? consRev * param(p, 'labConsumerComputeShare') + bizRev * param(p, 'labEnterpriseComputeShare') + (comp.training[lab] ?? 0)
      : labRevenue[lab] * param(p, 'computeCostShare');
  }
  // Business work moved to open models is self-hosted: each business segment's payer rents the compute itself, out of
  // the budget it no longer pays the labs (so it never spends more than its segment's spend).
  const r = comp.openComputePerTask ?? param(p, 'openComputePerTask');
  const perDollar = selfHostComputePerDollar(p, c.priceElasticity.values[s.q], r);
  for (const seg of BUSINESS) {
    const selfHost = spendBySegment[seg] * (1 - fixedMass) * biz.open * perDollar;
    if (selfHost > 0) computeNeedUsd[SEGMENT_PAYER[seg]] = (computeNeedUsd[SEGMENT_PAYER[seg]] ?? 0) + selfHost;
  }
  const physicalAiSpend = spendBySegment.physicalAi;
  if (physicalAiSpend > 0)
    flows.push({ quarter, from: SEGMENT_PAYER.physicalAi, to: PHYSICAL_AI_SELLER, amountUsd: physicalAiSpend, kind: 'customer-spend', label: PHYSICAL_LABEL });
  return { spendBySegment, labRevenue, computeNeedUsd, physicalAiSpend, ceilingBound, flows };
}

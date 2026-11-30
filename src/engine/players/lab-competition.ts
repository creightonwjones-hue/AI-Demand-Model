// Lab competition (spec §8.2/§8.4, owner decision 2026-11-28): replaces "drift toward the leader".
// - Quality (Epoch Capabilities Index) rises with cumulative training spend along a scaling slope (scalingB ECI points
//   per 10× training compute, fitted from Epoch's frontier record).
// - Shares are logit in quality, with a brand constant per lab set so the as-of shares are reproduced exactly (Berry
//   1994 inversion); the "open models" option competes for business spend only.
// - Each lab chooses training spend (−20% / hold / +20%) by quantal choice on the value of the share it would gain net
//   of training cost. A leader gains less from a quality step than a challenger, because part of its gain comes out of
//   its own sales (the replacement effect, Reinganum 1983) — so challengers can leapfrog.
// - Entry: when a new lab built on open models would earn more than entryCost over the horizon, the AI start-ups
//   aggregate joins the logit (expected entry only; random arrivals are phase 6).
// - Open-model substitution is measured effect by effect: compute per task, usage response, utilisation, and NVIDIA's
//   share of open inference — their product is the change in NVIDIA demand per dollar of work moving to open models.
import type { AsOfData } from '../asof';
import { makeRecord, theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';

export interface Competition {
  /** Labs in the logit (those with quality data, plus an entrant once entry pays). */
  labs: string[];
  quality: Record<string, number>;
  asc: Record<string, number>;
  /** This quarter's training spend (USD). */
  training: Record<string, number>;
  /** Cumulative training spend (USD). */
  stock: Record<string, number>;
  openQuality: number;
  /** Quarterly rise of the best open-weight model's quality over the last year of data. */
  openQualityGrowth: number;
  /** How far the best open model trailed the best frontier lab at asOf (ECI points); open quality never closes it. */
  openLag?: number;
  openAsc: number;
  /** Open vs frontier price per token (latest public), the proxy for compute per task. */
  openComputePerTask?: number;
}

const STEPS = [-0.2, 0, 0.2] as const;
const ENTRANT = 'ai-startups';
const QUARTERS_PER_YEAR = 4;

export const qualityGain = (stock: number, training: number, b: number): number =>
  stock > 0 && training > 0 ? b * Math.log10((stock + training) / stock) : 0;

/** Logit shares over the competing labs (and the open-model option when included); sums to 1. */
export function logitShares(c: Competition, betaQ: number, includeOpen: boolean): Record<string, number> {
  const u: Record<string, number> = {};
  for (const l of c.labs) u[l] = c.asc[l] + betaQ * c.quality[l];
  if (includeOpen) u.open = c.openAsc + betaQ * c.openQuality;
  const top = Math.max(...Object.values(u));
  const e = Object.fromEntries(Object.entries(u).map(([k, v]) => [k, Math.exp(v - top)]));
  const sum = Object.values(e).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v / sum]));
}

/** Share of a lab's revenue spent on inference, given the consumer/business mix of its segments. */
export function inferenceShare(p: EngineParams): number {
  const cons = param(p, 'segmentShareConsumer');
  const biz = param(p, 'segmentShareEnterprise') + param(p, 'segmentShareSovereign') + param(p, 'segmentShareChina');
  return (cons * param(p, 'labConsumerComputeShare') + biz * param(p, 'labEnterpriseComputeShare')) / (cons + biz);
}

/** Change in NVIDIA chip demand per dollar of business work moving from a lab's API to self-hosted open models. */
export function openSubstitution(p: EngineParams, elasticity: number, computePerTask: number): { ratio: number; parts: Record<string, number> } {
  const utilisation = param(p, 'labFleetUtilisation') / param(p, 'selfHostUtilisation');
  const cost = computePerTask * utilisation; // effective cost per task of self-hosting vs the lab's price
  const spend = cost ** (1 - elasticity);
  const parts = {
    computePerTask,
    utilisation,
    usageResponse: cost ** -elasticity,
    budgetCap: spend > 1 ? 1 / spend : 1, // usage can grow only until the business's diverted budget is spent
    perDollarOfLabCompute: 1 / param(p, 'labEnterpriseComputeShare'),
    nvidiaShare: param(p, 'nvShareOpenInference') / param(p, 'nvidiaShareOfAccelerators'),
  };
  return { ratio: Object.values(parts).reduce((a, b) => a * b, 1), parts };
}

/** Compute a business buys to self-host $1 of work it used to buy from a lab: usage responds to the effective cost
 *  per task (price ratio × utilisation penalty), and spending never exceeds the $1 it diverted. */
export const selfHostComputePerDollar = (p: EngineParams, elasticity: number, computePerTask: number): number =>
  Math.min(1, (computePerTask * (param(p, 'labFleetUtilisation') / param(p, 'selfHostUtilisation'))) ** (1 - elasticity));

const maxKnown = (data: AsOfData, id: string): number | undefined => {
  const v = data.series(id).map(x => x.value);
  return v.length ? Math.max(...v) : undefined;
};

/** Opening competition state from data known at asOf; undefined when no lab has quality data. */
export function initCompetition(data: AsOfData, labShares: Record<string, number>, revenue: Record<string, number>, p: EngineParams): Competition | undefined {
  const betaQ = param(p, 'betaQuality');
  const labs = Object.keys(labShares).filter(l => labShares[l] > 0 && maxKnown(data, `lab-quality-${l}`) !== undefined);
  const openPts = data.series('lab-quality-open');
  if (labs.length === 0 || openPts.length === 0) return undefined;
  const total = labs.reduce((t, l) => t + labShares[l], 0);
  const quality = Object.fromEntries(labs.map(l => [l, maxKnown(data, `lab-quality-${l}`)!]));
  const asc = Object.fromEntries(labs.map(l => [l, Math.log(labShares[l] / total) - betaQ * quality[l]]));
  const openQuality = Math.max(...openPts.map(x => x.value));
  const yearAgo = `${Number(data.asOf.slice(0, 4)) - 1}${data.asOf.slice(4)}`;
  const before = openPts.filter(x => x.date <= yearAgo).map(x => x.value);
  const openQualityGrowth = before.length ? (openQuality - Math.max(...before)) / QUARTERS_PER_YEAR : 0;
  const s0 = param(p, 'openShareStart');
  const train = Math.max(0, param(p, 'computeCostShare') - inferenceShare(p));
  // Labs with no public revenue at asOf train like the average lab with revenue; with none at all, no competition
  // model (the phase 2 drift rule stays).
  const known = labs.filter(l => (revenue[l] ?? 0) > 0);
  if (known.length === 0) return undefined;
  const avg = known.reduce((t, l) => t + revenue[l], 0) / known.length;
  const training = Object.fromEntries(labs.map(l => [l, ((revenue[l] ?? 0) > 0 ? revenue[l] : avg) * train]));
  const stock = Object.fromEntries(labs.map(l => [l, training[l] * param(p, 'trainingStockStartQuarters')]));
  // Latest quarter-end with both open and frontier prices.
  const open = data.series('compute-per-task-open'), frontier = data.series('compute-per-task-frontier');
  const pair = [...open].reverse().find(o => frontier.some(f => f.date === o.date));
  const fr = pair && frontier.find(f => f.date === pair.date);
  return { labs, quality, asc, training, stock, openQuality, openQualityGrowth,
    openLag: Math.max(0, Math.max(...labs.map(l => quality[l])) - openQuality),
    openAsc: Math.log(s0 / (1 - s0)) - betaQ * openQuality,
    ...(pair && fr && fr.value > 0 ? { openComputePerTask: pair.value / fr.value } : {}) };
}

const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export function decideLabCompetition(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const comp = s.market.competition;
  s.plan.labCompetition = false;
  if (!comp || !theoryOn(th, 'labCompetition')) return [];
  s.plan.labCompetition = true;
  const quarter = s.grid.quarters[s.q];
  const H = param(p, 'decisionHorizonQuarters'), b = param(p, 'scalingB'), betaQ = param(p, 'betaQuality');
  const margin = 1 - param(p, 'labOperatingCostRatio') - inferenceShare(p);
  const labSpend = Object.keys(s.market.labShares).reduce((t, l) => t + (s.memory[`rev:${l}`] ?? 0), 0);
  const shares = logitShares(comp, betaQ, false);
  const out: DecisionRecord[] = [];
  for (const lab of [...comp.labs]) {
    if (s.defaulted[lab]) continue;
    const T = comp.training[lab], C = comp.stock[lab], sh = shares[lab];
    const options = STEPS.map(g => {
      // The choice is a training level held over the horizon (limited look-ahead), so its quality effect accumulates.
      const dq = qualityGain(C, T * (1 + g) * H, b) - qualityGain(C, T * H, b);
      const gain = sh * (1 - sh) * betaQ * dq * (1 - sh) * labSpend * H * margin;
      const cost = T * g * H;
      return { label: g === 0 ? 'Hold' : `${g > 0 ? '+' : '−'}20%`, utility: gain - cost, parts: { shareGain: gain, trainingCost: -cost } };
    });
    const rec = makeRecord({ quarter, playerId: lab, game: 'payoff-table', lambda: param(p, 'lambdaLabCompetition'), options,
      question: 'How much to spend on training?',
      reason: (o, all) => `${o.label} training (${fmtB(T * (1 + STEPS[all.indexOf(o)]))} this quarter) at ${(sh * 100).toFixed(0)}% share; quality ${comp.quality[lab].toFixed(1)} vs best rival ${Math.max(...comp.labs.filter(x => x !== lab).map(x => comp.quality[x])).toFixed(1)}` });
    out.push(rec);
    comp.training[lab] = T * (1 + STEPS[rec.chosen]);
    comp.quality[lab] += qualityGain(C, comp.training[lab], b);
    comp.stock[lab] = C + comp.training[lab];
  }
  // Open models improve at their observed pace but stay at least their observed lag behind the best frontier lab.
  const frontier = Math.max(...comp.labs.filter(l => l !== ENTRANT).map(l => comp.quality[l]));
  comp.openQuality = Math.min(comp.openQuality + comp.openQualityGrowth, frontier - (comp.openLag ?? 0));

  // Expected entry: a new lab on open models with the weakest brand constant.
  if (!comp.labs.includes(ENTRANT) && s.market.labShares[ENTRANT] !== undefined) {
    const trial: Competition = { ...comp, labs: [...comp.labs, ENTRANT], quality: { ...comp.quality, [ENTRANT]: comp.openQuality },
      asc: { ...comp.asc, [ENTRANT]: Math.min(...comp.labs.map(l => comp.asc[l])) } };
    const profit = logitShares(trial, betaQ, true)[ENTRANT] * labSpend * H * margin;
    if (profit > param(p, 'entryCost')) {
      Object.assign(comp, { labs: trial.labs, quality: trial.quality, asc: trial.asc });
      comp.training[ENTRANT] = 0; comp.stock[ENTRANT] = 0;
      out.push({ quarter, playerId: ENTRANT, game: 'policy', question: 'Does a new lab enter?', chosen: 0,
        options: [{ label: 'Enter', utility: profit, parts: { expectedProfit: profit, entryCost: -param(p, 'entryCost') }, prob: 1 }],
        reason: `A new lab built on open models would earn ${fmtB(profit)} over ${H} quarters, more than the ${fmtB(param(p, 'entryCost'))} entry cost` });
    }
  }

  const r = comp.openComputePerTask ?? param(p, 'openComputePerTask');
  const sub = openSubstitution(p, c.priceElasticity.values[s.q], r);
  out.push({ quarter, playerId: 'large-enterprises', game: 'policy', question: 'What does moving work to open models do to NVIDIA demand?',
    options: [{ label: 'Open-model substitution', utility: sub.ratio, parts: sub.parts, prob: 1 }], chosen: 0,
    reason: `Each $1 of work moving to open models buys ${sub.ratio.toFixed(2)}× the NVIDIA chips it bought through a lab (compute per task ${r.toFixed(2)}, usage response ${sub.parts.usageResponse.toFixed(2)}, utilisation ${sub.parts.utilisation.toFixed(2)})` });
  return out;
}

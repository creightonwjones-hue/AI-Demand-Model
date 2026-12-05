// US government export controls on AI chips to China (spec §8.4, owner decision 2026-11-28): each quarter the US
// tightens, holds or loosens one step on the regime ladder (0 closed … 1 open); China then retaliates, accelerates its
// own chips or negotiates. The US weighs five political theories, each a switchable term whose weight is fitted by
// maximum likelihood on the 2022–2026 rule history, shrunk toward equal weights:
// - public interest: security (tighten when China is catching up) against lost US chip revenue in China;
// - regulatory capture: industry lobbying (no public lobbying data reachable yet, so no weight);
// - public choice: rule changes are avoided close to a federal election;
// - Baptists and bootleggers: security hawks plus protected beneficiaries (no public signal reachable yet, so no weight);
// - path dependence: a status-quo bonus, rules continuing in the direction of the last one, and a minimum gap between rules.
import type { AsOfData } from '../asof';
import { addQuarters } from '../../data/quarters';
import type { QuarterKey } from '../../data/schema';
import { argmaxIndex, quantal, solveTree, type GameNode } from '../games';
import { theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, DecisionRecord, EngineParams, Grid, Theories } from '../types';

const STEP = 0.25;
export const DIRS = [1, 0, -1] as const; // tighten, hold, loosen
const LABELS = ['Tighten', 'Hold', 'Loosen'] as const;
const PLAYER = 'us-government';
const QUARTERS_PER_YEAR = 4;
const MONTHS_PER_YEAR = 12;
const USD_UNIT = 1e11; // revenue enters in $100B a quarter
const FIT_STEPS = 2000;
const FIT_RATE = 0.05;

export interface GovRow { quarter: QuarterKey; dir: -1 | 0 | 1; gapShrink: number; revenue: number; proximity: number; lastDir: number; sinceChange: number }
export interface GovernmentState { regime: number; rows: GovRow[]; lastChange?: number }
export type GovWeights = { security: number; economy: number; capture: number; election: number; statusQuo: number; momentum: number; coalition: number };

/** Whole months from an ISO date to the next US federal election (Tuesday after the first Monday of November, even years). */
export function monthsToElection(iso: string): number {
  const d = new Date(iso + 'T00:00:00Z');
  for (let y = d.getUTCFullYear(); ; y++) {
    if (y % 2) continue;
    const nov1 = new Date(Date.UTC(y, 10, 1));
    const firstMonday = 1 + ((8 - nov1.getUTCDay()) % 7);
    const election = new Date(Date.UTC(y, 10, firstMonday + 1));
    if (election > d) {
      let months = (election.getUTCFullYear() - d.getUTCFullYear()) * MONTHS_PER_YEAR + election.getUTCMonth() - d.getUTCMonth();
      if (election.getUTCDate() < d.getUTCDate()) months--;
      return months;
    }
  }
}

const quarterEnd = (q: QuarterKey) => ({ 1: `${q.slice(0, 4)}-03-31`, 2: `${q.slice(0, 4)}-06-30`, 3: `${q.slice(0, 4)}-09-30`, 4: `${q.slice(0, 4)}-12-31` })[Number(q[5]) as 1 | 2 | 3 | 4];
const proximity = (q: QuarterKey) => Math.max(0, 1 - monthsToElection(quarterEnd(q)) / MONTHS_PER_YEAR);

/** The rule history and drivers known at asOf, one row per quarter from the grid start to the quarter before S. */
export function initGovernment(data: AsOfData, grid: Grid, start: QuarterKey): GovernmentState {
  const events = data.series('export-regime-history');
  const gap = new Map(data.series('policy-ai-gap').map(p => [p.date, p.value]));
  const rows: GovRow[] = [];
  let lastDir = 0, since = 0, lastChange: number | undefined;
  for (const q of grid.quarters) {
    if (q >= start) break;
    const inQ = events.filter(e => quarterEnd(q) >= e.date && e.date > quarterEnd(addQuarters(q, -1)));
    const net = inQ.reduce((t, e) => t + (/^Tighten/i.test(e.source?.title ?? '') ? 1 : /^Loosen/i.test(e.source?.title ?? '') ? -1 : 0), 0);
    const dir = (Math.sign(net) as -1 | 0 | 1);
    const g0 = gap.get(quarterEnd(addQuarters(q, -QUARTERS_PER_YEAR))), g1 = gap.get(quarterEnd(q));
    const rev = data.fact('nvidia', 'segmentRevenue', q, 'Data Center')?.value ?? 0;
    rows.push({ quarter: q, dir, gapShrink: g0 !== undefined && g1 !== undefined ? g0 - g1 : 0, revenue: rev / USD_UNIT,
      proximity: proximity(q), lastDir, sinceChange: since });
    if (dir !== 0) { lastDir = dir; since = 0; lastChange = grid.idx(q); } else since++;
  }
  const regime = events.length ? events[events.length - 1].value : 1;
  return { regime, rows, ...(lastChange !== undefined ? { lastChange } : {}) };
}

/** Feature values of option d (+1 tighten, 0 hold, −1 loosen), each switched by its theory. */
function features(r: Pick<GovRow, 'gapShrink' | 'revenue' | 'proximity' | 'lastDir'>, d: number, th: Theories): Record<keyof GovWeights, number> {
  const pi = theoryOn(th, 'publicInterest'), pc = theoryOn(th, 'publicChoice'), pd = theoryOn(th, 'pathDependence');
  return { security: pi * d * r.gapShrink, economy: pi * -d * r.revenue, capture: 0, election: pc * -Math.abs(d) * r.proximity,
    statusQuo: pd * (d === 0 ? 1 : 0), momentum: pd * d * r.lastDir, coalition: 0 };
}

const utility = (w: GovWeights, f: Record<keyof GovWeights, number>) =>
  (Object.keys(w) as (keyof GovWeights)[]).reduce((t, k) => t + w[k] * f[k], 0);

/** Maximum-likelihood weights (logit over tighten / hold / loosen) with a normal prior centred on equal weights. */
/** Utility of option d for a history row under fitted weights (what the fit's predictions use). */
export const govUtility = (w: GovWeights, r: GovRow, d: number, th: Theories): number => utility(w, features(r, d, th));

/** What the export-policy fit is estimated from (Step P: python/aidm/estimates/government.py fits it): per history row
 *  and option (tighten, hold, loosen) the feature values of the five fitted weights, the index of the actual move, which
 *  weights the theory switches leave active, and the row's direction (for the hit rates). */
export function governmentFitInputs(g: GovernmentState, th: Theories): { keys: string[]; X: number[][][]; actual: number[]; active: boolean[]; dir: number[] } {
  const keys = ['security', 'economy', 'election', 'statusQuo', 'momentum'] as const;
  const on: Record<string, number> = { security: theoryOn(th, 'publicInterest'), economy: theoryOn(th, 'publicInterest'),
    election: theoryOn(th, 'publicChoice'), statusQuo: theoryOn(th, 'pathDependence'), momentum: theoryOn(th, 'pathDependence') };
  return { keys: [...keys], X: g.rows.map(r => DIRS.map(d => { const f = features(r, d, th); return keys.map(k => f[k]); })),
    actual: g.rows.map(r => DIRS.indexOf(r.dir)), active: keys.map(k => on[k] === 1), dir: g.rows.map(r => r.dir) };
}

/** `hitRate`: share of past moves where the most likely option was the actual move (tighten or loosen);
 *  `directionRate`: share where the actual direction merely scored above the opposite one (a weaker measure). */
export function fitGovernment(g: GovernmentState, th: Theories, p: EngineParams): { weights: GovWeights; logLik: number; hitRate: number; directionRate: number; moves: number; notes: string[] } {
  const keys = ['security', 'economy', 'election', 'statusQuo', 'momentum'] as const;
  const on: Record<string, number> = { security: theoryOn(th, 'publicInterest'), economy: theoryOn(th, 'publicInterest'),
    election: theoryOn(th, 'publicChoice'), statusQuo: theoryOn(th, 'pathDependence'), momentum: theoryOn(th, 'pathDependence') };
  const w: GovWeights = { security: on.security, economy: on.economy, capture: 0, election: on.election, statusQuo: on.statusQuo, momentum: on.momentum, coalition: 0 };
  const sd = param(p, 'govPriorSd');
  const fs = g.rows.map(r => DIRS.map(d => features(r, d, th)));
  const actual = g.rows.map(r => DIRS.indexOf(r.dir));
  // Flat feature array [row][option][key] so the gradient loop does plain arithmetic (it runs on every model run).
  const K = keys.length, O = DIRS.length, n = g.rows.length;
  const X = new Float64Array(n * O * K);
  fs.forEach((f, i) => f.forEach((x, o) => keys.forEach((k, j) => { X[(i * O + o) * K + j] = x[k]; })));
  const wv = Float64Array.from(keys.map(k => w[k]));
  const active = keys.map(k => on[k] === 1);
  const grad = new Float64Array(K), u = new Float64Array(O);
  for (let it = 0; it < FIT_STEPS; it++) {
    for (let j = 0; j < K; j++) grad[j] = active[j] ? -(wv[j] - 1) / (sd * sd) : 0;
    for (let i = 0; i < n; i++) {
      let top = -Infinity;
      for (let o = 0; o < O; o++) { let t = 0; for (let j = 0; j < K; j++) t += wv[j] * X[(i * O + o) * K + j]; u[o] = t; if (t > top) top = t; }
      let sum = 0;
      for (let o = 0; o < O; o++) { u[o] = Math.exp(u[o] - top); sum += u[o]; }
      for (let j = 0; j < K; j++) {
        if (!active[j]) continue;
        let e = 0;
        for (let o = 0; o < O; o++) e += (u[o] / sum) * X[(i * O + o) * K + j];
        grad[j] += X[(i * O + actual[i]) * K + j] - e;
      }
    }
    for (let j = 0; j < K; j++) if (active[j]) wv[j] += (FIT_RATE * grad[j]) / Math.max(1, n);
  }
  keys.forEach((k, j) => { w[k] = wv[j]; });
  let logLik = 0, hits = 0, direction = 0, moves = 0;
  fs.forEach((f, i) => {
    const u = f.map(x => utility(w, x));
    logLik += Math.log(quantal(u, 1, 1)[actual[i]]);
    if (g.rows[i].dir !== 0) {
      moves++;
      if (u[actual[i]] > u[DIRS.indexOf(-g.rows[i].dir as -1 | 1)]) direction++;
      if (u.indexOf(Math.max(...u)) === actual[i]) hits++;
    }
  });
  return { weights: w, logLik, hitRate: moves ? hits / moves : 0, directionRate: moves ? direction / moves : 0, moves,
    notes: ['Regulatory capture has no weight: no public lobbying data was reachable (lda.senate.gov was down).',
      'Baptists and bootleggers has no weight: no public signal of security-hawk or beneficiary pressure was reachable.'] };
}

const fmtSign = (x: number) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(2);

export function decideGovernment(s: EngineState, _c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const g = s.government;
  if (!g) return [];
  const quarter = s.grid.quarters[s.q];
  const fitKey = `gov:fit:${['publicInterest', 'publicChoice', 'pathDependence'].map(t => theoryOn(th, t)).join('')}`;
  const fit = (s.govFit ??= {})[fitKey] ??= fitGovernment(g, th, p);
  const regime = s.memory['gov:regime'] ?? g.regime;
  s.memory['gov:regime0'] = regime;
  // Today's drivers: the capability gap from the lab-competition model when it runs (frontier minus open models), else
  // held at the last observation; NVIDIA's Data Center revenue last quarter; the election calendar.
  const comp = s.market.competition;
  if (comp) s.memory[`gov:gap:${s.q}`] = Math.max(...comp.labs.map(l => comp.quality[l])) - comp.openQuality;
  const g0 = s.memory[`gov:gap:${s.q - QUARTERS_PER_YEAR}`], g1 = s.memory[`gov:gap:${s.q}`];
  const last = g.rows[g.rows.length - 1];
  const row = { gapShrink: g0 !== undefined && g1 !== undefined ? g0 - g1 : 0, revenue: (s.memory['nv:dc'] ?? 0) / USD_UNIT,
    proximity: proximity(quarter), lastDir: s.memory['gov:lastDir'] ?? last?.lastDir ?? 0 };
  const lastChange = s.memory['gov:last'] ?? g.lastChange;
  const blocked = theoryOn(th, 'pathDependence') === 1 && lastChange !== undefined && s.q - lastChange < param(p, 'minQuartersBetweenRules');
  const r = param(p, 'chinaResponseWeight');
  const fx = DIRS.map(d => features(row, d, th));
  const us = fx.map(f => utility(fit.weights, f));
  // China's answer (assumed payoffs, scaled by chinaResponseWeight): retaliation hurts both, most after tightening;
  // accelerating its own chips pays most after tightening and costs the US security; negotiation pays after loosening.
  const china = (d: number): GameNode[] => [
    { id: `${d}-ret`, label: 'Retaliate', payoffs: { [PLAYER]: -r * Math.max(0, d) * (1 + row.revenue), china: r * (d > 0 ? 0.5 : -0.5) } },
    { id: `${d}-acc`, label: 'Accelerate domestic chips', payoffs: { [PLAYER]: -r * 0.3 * Math.max(0, d), china: r * (d > 0 ? 0.8 : 0.2) } },
    { id: `${d}-neg`, label: 'Negotiate', payoffs: { [PLAYER]: r * 0.2 * Math.max(0, -d), china: r * (d < 0 ? 1 : 0.3) } },
  ].map(n => ({ ...n, payoffs: { ...n.payoffs, [PLAYER]: n.payoffs[PLAYER] + us[DIRS.indexOf(d as -1 | 0 | 1)] } }));
  const tree = solveTree({ id: 'us', mover: PLAYER, label: 'US export rule', children: DIRS.map((d, i) => ({
    id: `us-${d}`, mover: 'china', label: LABELS[i], children: china(d),
    ...((d !== 0 && (blocked || regime - STEP * d < -1e-9 || regime - STEP * d > 1 + 1e-9)) ? { infeasible: true as const, note: blocked ? 'Too soon after the last rule' : 'Already at the end of the ladder' } : {}),
  })) }, param(p, 'lambdaGovernment'), Math.max(1, Math.max(...us) - Math.min(...us)));
  const i = argmaxIndex(tree.children!.map(k => k.prob ?? 0));
  const d = DIRS[i];
  const next = Math.min(1, Math.max(0, regime - STEP * d));
  s.plan.exportRegime = next;
  s.memory['gov:regime'] = next;
  if (d !== 0) { s.memory['gov:last'] = s.q; s.memory['gov:lastDir'] = d; }
  const f = fx[i];
  const total = Object.values(f).reduce((t, v, k) => t + Math.abs(v * Object.values(fit.weights)[k]), 0) || 1;
  const share = (keysOf: (keyof GovWeights)[]) => keysOf.reduce((t, k) => t + Math.abs(fit.weights[k] * f[k]), 0) / total;
  return [{ quarter, playerId: PLAYER, game: 'policy', question: 'Change the export rules for AI chips to China?', tree, chosen: i,
    options: tree.children!.map((k, j) => ({ label: k.label, utility: us[j], prob: k.prob ?? 0, parts: Object.fromEntries(Object.entries(fx[j]).map(([kk, v]) => [kk, v * fit.weights[kk as keyof GovWeights]])) })),
    theories: { publicInterest: share(['security', 'economy']), regulatoryCapture: 0, publicChoice: share(['election']),
      baptistsBootleggers: 0, pathDependence: share(['statusQuo', 'momentum']) },
    reason: `${LABELS[i]} (regime ${regime.toFixed(2)} → ${next.toFixed(2)}): China catching up by ${fmtSign(row.gapShrink)} ECI points a year, `
      + `NVIDIA Data Center revenue $${(row.revenue * 100).toFixed(0)}B a quarter, ${monthsToElection(quarterEnd(quarter))} months to the election`
      + (blocked ? '; too soon after the last rule to change again' : '') + ` (the fitted model's most likely choice matches ${Math.round(fit.hitRate * fit.moves)} of ${fit.moves} past rule changes)` }];
}

// Estimates precomputed by Python (Step P, python/aidm/estimates → data/build/estimates.json): the engine reads them
// and never estimates these itself. A missing key stops the run with a message naming it (design §4.3).
import { z } from 'zod';
import type { AsOfData } from './asof';
import type { GovWeights } from './players/government';

const GovWeightsSchema = z.object({ security: z.number(), economy: z.number(), capture: z.number(), election: z.number(),
  statusQuo: z.number(), momentum: z.number(), coalition: z.number() });
const GovFitSchema = z.object({
  weights: GovWeightsSchema,
  /** Standard error of each weight (Laplace approximation at the fitted optimum; 0 for switched-off theories). */
  sd: GovWeightsSchema,
  /** Covariance of the weights, 7×7 in the order of `weights` (for drawing correlated weights). */
  cov: z.array(z.array(z.number())),
  logLik: z.number(), hitRate: z.number(), directionRate: z.number(), moves: z.number(),
});
export const EstimatesSchema = z.object({
  /** Step function over as-of dates: the rates known from `from` until the next entry. Sorted by `from`. */
  realisation: z.array(z.object({ from: z.string(), rates: z.record(z.string(), z.number()), pooled: z.number() })),
  /** asOf → condition id → estimate (hold-last: sigma, null when there is no move to measure; trend-decay: growth). */
  conditions: z.record(z.string(), z.record(z.string(), z.object({
    sigma: z.number().nullable().optional(),
    /** Step P upgrade 4: the range from past errors of holding the last value, per quarter ahead (log or level tails). */
    errorBand: z.object({ lo: z.array(z.number()), hi: z.array(z.number()), origins: z.number() }).optional(),
    /** The replay that chose between it and the random-walk range (mean interval scores; lower is better). */
    rangeCheck: z.object({ randomWalk: z.number(), errors: z.number(), origins: z.number() }).optional(),
    growth: z.number().optional(), basis: z.enum(['history', 'series', 'long-run']).optional(), steps: z.number().optional(),
  }))),
  /** "asOf|start|combo" → export-policy fit; combo = on/off of publicInterest, publicChoice, pathDependence. */
  government: z.record(z.string(), GovFitSchema),
  /** Restraint design 2026-12-19 §5.2: asOf → firm → annualised log volatility and drift of its AI demand proxy (null
   *  when there is no history to measure), with standard errors and the basis in words. */
  demand: z.record(z.string(), z.record(z.string(), z.object({
    sigma: z.number().nullable(), drift: z.number().nullable(), sigmaSe: z.number().nullable(), driftSe: z.number().nullable(),
    n: z.number(), source: z.string(),
  }))),
  /** §5.4: asOf → firm → slope of the abnormal return on the capex surprise at earnings (event study). */
  investor: z.record(z.string(), z.record(z.string(), z.object({
    beta: z.number(), se: z.number().nullable(), events: z.number(), method: z.string(),
  }))),
  /** Cloud equity-raise design 2026-12-20: asOf → share-price drop on an equity raise, a + b × (amount ÷ market value),
   *  pooled over the borrowing-funded clouds' raises known then, with standard errors and the method in words. */
  equity: z.record(z.string(), z.object({
    a: z.number(), b: z.number(), aSe: z.number().nullable(), bSe: z.number().nullable(), events: z.number(), method: z.string(),
  })).optional(),
  /** Politics design 2026-12-19 §5.3, §8: asOf → each power region's data-centre load split over its model states, and the
   *  quarterly chance a planned project is blocked or delayed locally (Data Center Watch), with the method in words. */
  politics: z.record(z.string(), z.object({
    stateShares: z.record(z.string(), z.record(z.string(), z.number())),
    localRisk: z.object({ blockPerQuarter: z.number(), delayPerQuarter: z.number(), delayQuarters: z.number(), n: z.number(), method: z.string() }),
  })),
  /** §6: shapes of the telecom and shale investment busts and the range across them. */
  busts: z.object({
    range: z.object({ peakToTrough: z.tuple([z.number(), z.number()]), slowdownToPeak: z.tuple([z.number(), z.number()]) }),
  }).passthrough(),
});
export type Estimates = z.infer<typeof EstimatesSchema>;
export type GovFit = { weights: GovWeights; sd: GovWeights; cov: number[][]; logLik: number; hitRate: number; directionRate: number; moves: number };

const missing = (key: string) => new Error(`estimate missing: ${key} — run npm run data:build`);

/** Realisation rates by deal type known at the view's as-of date. */
export function realisationRates(view: AsOfData): { rates: Record<string, number>; pooled: number } {
  const e = view.estimates;
  if (!e) throw missing(`realisation|${view.asOf}`);
  let found: Estimates['realisation'][number] | undefined;
  for (const x of e.realisation) if (x.from <= view.asOf) found = x;
  if (!found) throw missing(`realisation|${view.asOf}`);
  return found;
}

/** A condition's estimate at the view's as-of date. */
export function conditionEstimate(view: AsOfData, id: string): Estimates['conditions'][string][string] {
  const c = view.estimates?.conditions[view.asOf]?.[id];
  if (!c) throw missing(`conditions|${view.asOf}|${id}`);
  return c;
}

/** The export-policy fit for a run from `asOf` starting at `start` with the given theory combination. */
export function governmentFit(e: Estimates | undefined, asOf: string, start: string, combo: string): GovFit {
  const key = `${asOf}|${start}|${combo}`;
  const f = e?.government[key];
  if (!f) throw missing(`government|${key}`);
  return f;
}

/** A hyperscaler's demand volatility and drift known at `asOf` (restraint design §5.2). */
export function demandEstimate(e: Estimates | undefined, asOf: string, firm: string): Estimates['demand'][string][string] {
  const d = e?.demand?.[asOf]?.[firm];
  if (!d) throw missing(`demand|${asOf}|${firm}`);
  return d;
}

export type EquityEstimate = NonNullable<Estimates['equity']>[string];
/** Before enough raises are known: the average announcement drop of seasoned equity offerings (Asquith & Mullins 1986). */
export const ASSUMED_EQUITY_DROP: EquityEstimate = { a: -0.03, b: 0, aSe: null, bSe: null, events: 0, method: 'assumption: −3% (Asquith & Mullins 1986)' };
const MAX_EQUITY_DROP = -0.5;

/** Announcement share-price drop for a raise of `size` × market value: a + b × size from the measured estimate (absent:
 *  the assumption), never a gain and never below −50%. */
export function equityDrop(est: EquityEstimate | undefined, size: number): number {
  const e = est ?? ASSUMED_EQUITY_DROP;
  return Math.max(MAX_EQUITY_DROP, Math.min(0, e.a + e.b * size));
}

/** A hyperscaler's investor reaction to capex news known at `asOf` (restraint design §5.4). */
export function investorEstimate(e: Estimates | undefined, asOf: string, firm: string): Estimates['investor'][string][string] {
  const d = e?.investor?.[asOf]?.[firm];
  if (!d) throw missing(`investor|${asOf}|${firm}`);
  return d;
}

/** State shares per power region and the local block/delay rate known at `asOf` (politics design §5.3). */
export function politicsEstimate(e: Estimates | undefined, asOf: string): Estimates['politics'][string] {
  const d = e?.politics?.[asOf];
  if (!d) throw missing(`politics|${asOf}`);
  return d;
}

/** The range of past busts' peak-to-trough decline and slowdown-to-peak quarters (restraint design §6). */
export function bustRanges(e: Estimates | undefined): Estimates['busts']['range'] {
  if (!e?.busts) throw missing('busts');
  return e.busts.range;
}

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

// Decision-record helpers, the theory switches (config/theories.json) and the no-look-ahead view of conditions that
// players decide on. Browser-safe.
import { z } from 'zod';
import type { QuarterKey } from '../data/schema';
import { argmaxIndex, quantal } from './games';
import type { Conditions, DecisionOption, DecisionRecord, GameKind, Theories } from './types';

/** A decision is trivial (summary line only) when its most likely option has at least this probability. */
export const TRIVIAL_PROB = 0.99;

export interface RecordInput {
  quarter: QuarterKey;
  playerId: string;
  game: GameKind;
  question: string;
  lambda: number;
  /** Fixed utility unit for quantal(); default: the options' spread. */
  scale?: number;
  options: Omit<DecisionOption, 'prob'>[];
  reason: (chosen: DecisionOption, all: DecisionOption[]) => string;
  table?: DecisionRecord['table'];
  tree?: DecisionRecord['tree'];
  theories?: Record<string, number>;
}

/** Quantal probabilities over the options, the argmax as the choice (ties by option order), and the reason line.
 *  Non-finite utilities are recorded as 0 after the probabilities are set, so nothing non-finite reaches the log. */
export function makeRecord(r: RecordInput): DecisionRecord {
  const probs = quantal(r.options.map(o => o.utility), r.lambda, r.scale);
  const finite = (x: number) => (Number.isFinite(x) ? x : 0);
  const options = r.options.map((o, i) => ({ label: o.label, utility: finite(o.utility),
    parts: Object.fromEntries(Object.entries(o.parts).map(([k, v]) => [k, finite(v)])), prob: probs[i] }));
  const chosen = argmaxIndex(probs);
  // Degenerate choices say so (Review Focus 2): non-finite values, or every option worth the same.
  const nonFinite = r.options.some(o => !Number.isFinite(o.utility));
  const finiteU = r.options.filter(o => Number.isFinite(o.utility)).map(o => o.utility);
  const tied = !nonFinite && finiteU.length > 1 && Math.max(...finiteU) === Math.min(...finiteU);
  const note = nonFinite ? ' (some options had values that are not finite; they count as worst)'
    : tied ? ' (options tied: chosen by option order)' : '';
  const rec: DecisionRecord = { quarter: r.quarter, playerId: r.playerId, game: r.game, question: r.question, options,
    chosen, reason: r.reason(options[chosen], options) + note };
  if (note) rec.degenerate = true;
  if (r.table) rec.table = r.table;
  if (r.tree) rec.tree = r.tree;
  if (r.theories) rec.theories = r.theories;
  return rec;
}

/** A trivial decision (one option ≥ TRIVIAL_PROB and no shortfall) keeps only its chosen option and reason; anything
 *  else is returned unchanged. */
export function compactRecord(rec: DecisionRecord, shortfall: boolean): DecisionRecord {
  if (shortfall || rec.options[rec.chosen].prob < TRIVIAL_PROB) return rec;
  const { table: _t, tree: _g, ...rest } = rec;
  return { ...rest, options: [rec.options[rec.chosen]], chosen: 0 };
}

/** Conditions as a player sees them in quarter qi: every later quarter holds the value at qi (no look-ahead). */
export function conditionsAt(c: Conditions, qi: number): Conditions {
  const out = {} as Conditions;
  for (const [id, path] of Object.entries(c) as [keyof Conditions, Conditions[keyof Conditions]][]) {
    const hold = <T>(xs: T[]) => xs.map((x, i) => (i <= qi ? x : xs[qi]));
    out[id] = { ...path, values: hold(path.values), origin: hold(path.origin), low: hold(path.low), high: hold(path.high) };
  }
  return out;
}

const TheoriesSchema = z.object({
  decisionsMode: z.enum(['games', 'rules']),
  theories: z.record(z.string(), z.object({ enabled: z.boolean(), where: z.string().min(1), note: z.string().min(1) })),
});

export function parseTheories(raw: unknown, path = 'config/theories.json'): Theories {
  const parsed = TheoriesSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid theories in ${path}: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return parsed.data;
}

/** 1 when the theory is listed and enabled, else 0 — multiplies that theory's utility term. */
export const theoryOn = (th: Theories, name: string): number => (Object.hasOwn(th.theories, name) && th.theories[name].enabled ? 1 : 0);

/** Phase 2 behaviour: no players, no decisions. */
export const RULES_MODE: Theories = { decisionsMode: 'rules', theories: {} };

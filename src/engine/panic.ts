// Panic that spreads (owner decision 2026-12-24): a failure makes money dearer and scarcer for the others. Games mode with
// theory `panicSpreads` only. Two channels, both starting the quarter after the failure and fading by `panicFade` a quarter:
//
// - Whole market: the Baa credit spread and the VIX rise with the money lost against US GDP. Sized on Lehman 2008, the only
//   failure large enough to measure; WorldCom moved both more for its size, Enron and General Motors not at all.
// - Lenders to AI firms: the share of their AI loans they lost is the share by which they lend less, both in how much and
//   in how high a debt load they accept (the bank capital channel: Holmstrom & Tirole 1997). No parameter of its own.
import { theoryOn } from './decisions';
import type { EngineState } from './init';
import { param } from './params';
import type { Conditions, EngineParams } from './types';

const PCT = 100;
const MARKET = 'panic:market', LENDERS = 'panic:lenders';
/** The debt-funded clouds and labs that borrow against the AI business. */
export const AI_BORROWERS: readonly string[] = ['oracle', 'coreweave', 'nebius', 'lambda', 'openai', 'anthropic', 'spacex', 'ai-startups', 'cerebras', 'mistral'];

export const panicOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'panicSpreads') === 1;

/** Conditions this run may change: credit spread and equity sentiment get their own copy. */
export const ownConditions = (c: Conditions): Conditions => ({ ...c,
  creditSpread: { ...c.creditSpread, values: [...c.creditSpread.values] }, equitySentiment: { ...c.equitySentiment, values: [...c.equitySentiment.values] } });

/** Start of a quarter: adds what is left of the panic to the market's own path. */
export function applyPanic(s: EngineState, c: Conditions, p: EngineParams): void {
  const lost = s.memory[MARKET] ?? 0; // percent of GDP
  if (!panicOn(s) || !(lost > 0)) return;
  c.creditSpread.values[s.q] += lost * param(p, 'panicSpreadPerGdpPct');
  c.equitySentiment.values[s.q] += lost * param(p, 'panicVixPerGdpPct');
}

/** Lenders' cut in lending to AI firms, 0 (none) to 1 (closed). */
export const lendersCut = (s: EngineState): number => (panicOn(s) ? Math.min(1, s.memory[LENDERS] ?? 0) : 0);

const debtOf = (s: EngineState, id: string): number => s.ledger.sheets[id]?.debt.reduce((t, d) => t + d.principal, 0) ?? 0;

/**
 * End of a quarter: old panic fades, this quarter's failures add to it. `failures`: each failed firm's debt, what lenders got
 * back from its chips, and the stakes others wrote off.
 */
export function notePanic(s: EngineState, failures: { debt: number; recovered: number; stakes: number }[], p: EngineParams): void {
  if (!panicOn(s)) return;
  const m = s.memory, keep = 1 - param(p, 'panicFade');
  const sum = (f: (x: typeof failures[number]) => number) => failures.reduce((t, x) => t + f(x), 0);
  const failedDebt = sum(x => x.debt), loans = failedDebt + AI_BORROWERS.filter(id => !s.defaulted[id]).reduce((t, id) => t + debtOf(s, id), 0);
  m[MARKET] = (m[MARKET] ?? 0) * keep + (sum(x => x.debt + x.stakes) / param(p, 'usGdpUsd')) * PCT;
  m[LENDERS] = Math.min(1, (m[LENDERS] ?? 0) * keep + (loans > 0 ? sum(x => Math.max(0, x.debt - x.recovered)) / loans : 0));
}

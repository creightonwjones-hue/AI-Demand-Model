// Rating ladder (owner decision 2026-12-22): debt ÷ yearly operating cash flow sets a firm's credit grade; the grade sets
// the rate on its new loans; past the last step lenders stop. Games mode with theory `ratingLadder` only. The gaps between
// grades are market data (FRED ICE BofA option-adjusted spreads by grade); the steps are assumptions around the US
// regulators' 6× debt/EBITDA warning line (SR 13-3).
import type { QuarterKey } from '../data/schema';
import { addQuarters } from '../data/quarters';
import type { AsOfData } from './asof';
import { theoryOn } from './decisions';
import type { EngineState } from './init';
import { lendersCut } from './panic';
import { param } from './params';
import type { EngineParams } from './types';

export const GRADES = ['A', 'BBB', 'BB', 'B', 'CCC'] as const;
export type Grade = typeof GRADES[number];
export interface CreditGrade { grade: Grade; lendable: boolean }

const QUARTERS_PER_YEAR = 4;
/** Clouds whose whole business is renting AI compute: rated below a diversified firm with the same debt load. */
const AI_ONLY: readonly string[] = ['coreweave', 'nebius', 'lambda'];

export const ladderOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'ratingLadder') === 1;

/** Grade for a debt ÷ yearly cash flow multiple, `below` steps lower for business risk. Only leverage stops lending, at a
 *  limit lowered by `cut` while lenders nurse losses (panic.ts). */
export function gradeOf(multiple: number, below: number, p: EngineParams, cut = 0): CreditGrade {
  const tops = [param(p, 'gradeMaxLeverageA'), param(p, 'gradeMaxLeverageBBB'), param(p, 'gradeMaxLeverageBB'), param(p, 'gradeMaxLeverageB')];
  const step = tops.filter(t => multiple > t).length;
  return { grade: GRADES[Math.min(GRADES.length - 1, step + below)], lendable: multiple <= param(p, 'maxLendingLeverage') * (1 - cut) };
}

/** Yearly rate (percent) on a new loan: risk-free plus the market's Baa spread scaled to the grade. */
export const loanRatePct = (g: Grade, riskFree: number, baaSpread: number, p: EngineParams): number =>
  riskFree + baaSpread * param(p, `gradeSpreadRatio${g}`);

/** `ocfyr:<id>`: reported whole-company operating cash flow a year (mean of up to 4 quarters known before the start). */
export function yearlyCashFlowAtStart(data: AsOfData, id: string, last: QuarterKey): Record<string, number> {
  const xs = Array.from({ length: QUARTERS_PER_YEAR }, (_, k) => data.fact(id, 'operatingCashFlow', addQuarters(last, -k))?.value)
    .filter((x): x is number => x !== undefined);
  return xs.length ? { [`ocfyr:${id}`]: (xs.reduce((a, b) => a + b, 0) / xs.length) * QUARTERS_PER_YEAR } : {};
}

/** Whole-company cash flow a year: the reported start plus the growth of AI rent since, after operating costs. A firm
 *  with nothing reported has only its modelled cash flow. */
export function yearlyCashFlow(s: EngineState, id: string, p: EngineParams): number {
  const m = s.memory, rent = m[`rent:${id}`] ?? 0, base = m[`ocfyr:${id}`];
  const keep = 1 - param(p, 'cloudOperatingCostRatio');
  if (base === undefined) return QUARTERS_PER_YEAR * (m[`ocf:${id}`] ?? rent * keep);
  if (m[`rentbase:${id}`] === undefined && m[`rent:${id}`] !== undefined) m[`rentbase:${id}`] = rent;
  return base + QUARTERS_PER_YEAR * (rent - (m[`rentbase:${id}`] ?? rent)) * keep;
}

/**
 * Quarterly cash a debt-funded cloud earns outside the model's AI rent (Oracle's software business): its reported yearly
 * cash flow less the AI rent it opened with and its non-AI capex, held flat like big tech's core cash. The grade counts
 * this cash, so the ledger must hold it too. 0 for AI-only clouds, and with the ladder off (the earlier behaviour).
 */
export function otherBusinessCash(s: EngineState, id: string, p: EngineParams): number {
  const base = s.memory[`ocfyr:${id}`];
  if (!ladderOn(s) || AI_ONLY.includes(id) || base === undefined) return 0;
  yearlyCashFlow(s, id, p); // notes the opening rent
  const nonAi = (s.memory[`capex:${id}`] ?? 0) * (1 - param(p, 'hyperscalerAiCapexShare'));
  return Math.max(0, base / QUARTERS_PER_YEAR - (s.memory[`rentbase:${id}`] ?? 0) * (1 - param(p, 'cloudOperatingCostRatio')) - nonAi);
}

export function creditGrade(s: EngineState, id: string, p: EngineParams): CreditGrade {
  const debt = s.ledger.sheets[id]?.debt.reduce((t, d) => t + d.principal, 0) ?? 0;
  const cash = yearlyCashFlow(s, id, p);
  return gradeOf(debt <= 0 ? 0 : cash > 0 ? debt / cash : Infinity, AI_ONLY.includes(id) ? param(p, 'aiOnlyCloudGradeSteps') : 0, p, lendersCut(s));
}

/** Yearly rate (percent) `id` pays on a new loan this quarter; with the ladder off, risk-free + Baa spread + `flatExtra`. */
export const newLoanPct = (s: EngineState, id: string, riskFree: number, baaSpread: number, flatExtra: number, p: EngineParams): number =>
  (ladderOn(s) ? loanRatePct(creditGrade(s, id, p).grade, riskFree, baaSpread, p) : riskFree + baaSpread + flatExtra);

/** Yearly rate (percent) on reported debt with no stated rate: mostly fixed-rate bonds, so it stays at the grade the firm
 *  opened with. */
export function openingLoanPct(s: EngineState, id: string, riskFree: number, baaSpread: number, p: EngineParams): number {
  const i = (s.memory[`grade0:${id}`] ??= GRADES.indexOf(creditGrade(s, id, p).grade));
  return loanRatePct(GRADES[i], riskFree, baaSpread, p);
}

/** Lenders' answer for the quarter, given once when the firm decides (players/debt-clouds.ts) and read by the layers, so
 *  it cannot flip between the firm's plan and its payments. */
export const shutOut = (s: EngineState, id: string): boolean => s.memory[`shut:${id}`] === 1;

/** Whether lenders still lend to `id` on leverage grounds (always, with the ladder off). */
export const lendable = (s: EngineState, id: string, p: EngineParams): boolean => !ladderOn(s) || creditGrade(s, id, p).lendable;

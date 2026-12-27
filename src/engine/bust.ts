// Bust effects (owner decision 2026-12-23, after BIS WP 1367): what a failure does to everyone else. Games mode only.
//
// `fireSale`: a failed cloud's GPUs do not vanish. Lenders seize them and sell a part each quarter into that quarter's chip
// market. Buyers pay from their normal chip budgets, so with V of used chips offered (at the usual used price) and M
// of planned chip orders, the price falls to M/(M+V) of the usual one: many sellers or few buyers both push it down
// (Shleifer & Vishny 1992, cash in the market). The money spent on used chips is not spent on new ones.
//
// `labFailure`: a lab can run out of lenders. When it fails its
// backers write off their stakes and nobody funds a new lab round for a while. What becomes of the lab, its customers and its
// contracts depends on how it ends: lab-endings.ts.
import { theoryOn } from './decisions';
import { chipBookValue } from './layers/finance';
import type { EngineState } from './init';
import { contractStands, fateOf, USUAL_ENDING } from './lab-endings';
import { lendersCut } from './panic';
import { CASH_FUNDED } from './layers/clouds';
import { param } from './params';
import { energisedMw } from './power/sites';
import type { EngineEvent, EngineParams, Flow } from './types';

/** Holds seized and distressed GPUs until they are resold. */
export const USED_CHIP_SELLER = 'private-credit-other';
const FACTOR = 'used:factor';
const FREEZE = 'labs:frozenUntil';
const QUARTERS_PER_YEAR = 4;
const SMALL_POOL_USD = 5e8;
const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export const fireSaleOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'fireSale') === 1;
export const labFailureOn = (s: EngineState): boolean => !!s.theories && theoryOn(s.theories, 'labFailure') === 1;

/** Used-GPU price as a share of its usual level after the latest sales (1 with nothing on sale). */
export const usedPriceFactor = (s: EngineState): number => (fireSaleOn(s) ? s.memory[FACTOR] ?? 1 : 1);

/** Lenders take a failed cloud's GPUs and the power already connected for them. */
export function seizeFleet(s: EngineState, cloud: string): void {
  const from = s.ledger.sheets[cloud], to = s.ledger.sheets[USED_CHIP_SELLER];
  if (!fireSaleOn(s) || !from || !to) return;
  to.chipVintages.push(...from.chipVintages);
  from.chipVintages = [];
  if (!s.power) return;
  const q = s.grid.quarters[s.q], mw = energisedMw(s, cloud, s.q);
  const region = s.power.sites.find(x => x.owner === cloud)?.region;
  s.power.sites = s.power.sites.filter(x => x.owner !== cloud || x.energisedQuarter > q);
  if (mw > 0 && region) s.power.sites.push({ id: `${cloud}:seized`, owner: USED_CHIP_SELLER, region, mw, connection: 'firm', energisedQuarter: q, derate: 1, aggregate: true });
}

/** Share of planned chip orders that goes to used chips instead, and the price, for `offered` against `orders` (USD). */
export const usedMarket = (offered: number, orders: number): { factor: number } => ({ factor: offered > 0 ? (orders > 0 ? orders / (orders + offered) : 0) : 1 });

/**
 * One quarter's sale of seized chips. Cuts `orders` (maker → buyer → USD) by what buyers spend on used chips, moves the
 * chips and their power, and returns the payments and what each buyer spent.
 */
export function sellUsedChips(s: EngineState, orders: Record<string, number>[], usualPrice: number, p: EngineParams):
  { flows: Flow[]; spent: Record<string, number>; event?: EngineEvent } {
  const none = { flows: [], spent: {} };
  if (!fireSaleOn(s)) return none;
  const quarter = s.grid.quarters[s.q], pool = s.ledger.sheets[USED_CHIP_SELLER];
  const worth = usualPrice * chipBookValue(s, USED_CHIP_SELLER, p);
  s.memory[FACTOR] = 1;
  if (!pool || !(worth > 0)) return none;
  const part = worth <= SMALL_POOL_USD ? 1 : 1 / param(p, 'usedChipSaleQuarters');
  const byBuyer: Record<string, number> = {};
  for (const m of orders) for (const [b, usd] of Object.entries(m)) if (usd > 0 && s.ledger.sheets[b]) byBuyer[b] = (byBuyer[b] ?? 0) + usd;
  const total = Object.values(byBuyer).reduce((t, x) => t + x, 0);
  const { factor } = usedMarket(worth * part, total);
  s.memory[FACTOR] = factor;
  if (total <= 0) return none;
  const flows: Flow[] = [], spent: Record<string, number> = {};
  const mw = s.power ? energisedMw(s, USED_CHIP_SELLER, s.q) : 0;
  const region = s.power?.sites.find(x => x.owner === USED_CHIP_SELLER)?.region;
  for (const [b, usd] of Object.entries(byBuyer)) {
    const share = usd / total;
    spent[b] = worth * part * factor * share;
    flows.push({ quarter, from: b, to: USED_CHIP_SELLER, amountUsd: spent[b], kind: 'gpu-sale', label: 'Buys used GPUs' });
    // Booked at what the buyer paid, keeping each chip's age.
    for (const v of pool.chipVintages) s.ledger.sheets[b].chipVintages.push({ ...v, units: v.units * part * share, costUsd: v.costUsd * part * share * usualPrice * factor });
    if (mw > 0 && region) s.power!.sites.push({ id: `${b}:used:${quarter}`, owner: b, region, mw: mw * part * share, connection: 'firm', energisedQuarter: quarter, derate: 1, aggregate: true });
  }
  for (const m of orders) for (const b of Object.keys(m)) if (byBuyer[b]) m[b] *= factor;
  pool.chipVintages = part === 1 ? [] : pool.chipVintages.map(v => ({ ...v, units: v.units * (1 - part), costUsd: v.costUsd * (1 - part) }));
  if (s.power) for (const x of s.power.sites) if (x.owner === USED_CHIP_SELLER) x.mw *= 1 - part;
  return { flows, spent, event: { quarter, entityId: USED_CHIP_SELLER, kind: 'fire-sale',
    reason: `Lenders sold used GPUs for ${fmtB(worth * part * factor)}, ${Math.round((1 - factor) * 100)}% below the usual used price` } };
}

/** Whether lenders cover a lab's shortfall: its debt may not pass a multiple of its yearly revenue. A lab with no
 *  revenue in the model cannot be judged and is lent to as before; nor can SpaceX, whose rockets and Starlink are not in it. */
export function labCanBorrow(s: EngineState, lab: string, short: number, quarterRevenue: number, p: EngineParams): boolean {
  if (!labFailureOn(s) || !(quarterRevenue > 0) || lab === 'spacex') return true;
  const debt = s.ledger.sheets[lab]?.debt.reduce((t, d) => t + d.principal, 0) ?? 0;
  return debt + short <= param(p, 'labMaxDebtToRevenue') * (1 - lendersCut(s)) * QUARTERS_PER_YEAR * quarterRevenue;
}

/** Stakes in a lab by backer (USD): money firmly invested in public deals, or the disclosed value of Microsoft's OpenAI stake. */
export function labStakes(s: EngineState, lab: string, p: EngineParams): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of Object.values(s.deals)) {
    const usd = d.values.hardMinimumUsd ?? 0;
    if (!d.types.includes('equity') || !d.payees.includes(lab) || d.payers.length !== 1 || !(usd > 0)) continue;
    out[d.payers[0]] = (out[d.payers[0]] ?? 0) + usd;
  }
  if (s.deals['microsoft-openai-recap-2025']?.payees.includes(lab)) out.microsoft = (out.microsoft ?? 0) + param(p, 'microsoftOpenAiStakeUsd');
  return out;
}

/** Who takes over a failed lab: its largest big-tech backer, else the big-tech firm with the most cash. */
function buyerOf(s: EngineState, stakes: Record<string, number>): string | undefined {
  const firms = CASH_FUNDED.filter(id => s.active[id] !== false && !s.defaulted[id] && s.ledger.sheets[id]);
  return [...firms].sort((a, b) => (stakes[b] ?? 0) - (stakes[a] ?? 0) || s.ledger.sheets[b].cash - s.ledger.sheets[a].cash)[0];
}

/** What a lab's failure does to the others; returns each backer's write-down (a loss, no cash moves) and the events. */
export function closeLab(s: EngineState, lab: string, revenue: number, p: EngineParams): { losses: Record<string, number>; events: EngineEvent[] } {
  if (!labFailureOn(s)) return { losses: {}, events: [] };
  const quarter = s.grid.quarters[s.q];
  const stakes = Object.fromEntries(Object.entries(labStakes(s, lab, p)).filter(([b]) => s.ledger.sheets[b]));
  // It keeps its place in the shares: they say what customers would have spent with it, which lab-endings.ts then divides.
  const again = fateOf(s, lab) !== undefined;
  const planned = s.scenario?.labFailure;
  const ending = again ? 'closes' : (planned?.lab === lab && planned.quarter === quarter ? planned.ending : undefined) ?? USUAL_ENDING;
  const buyer = ending === 'bought' ? buyerOf(s, stakes) : undefined;
  (s.labFates ??= {})[lab] = { ending: ending === 'bought' && !buyer ? 'closes' : ending, q: s.q, revenue, ...(buyer ? { buyer } : {}) };
  // Contracts it does not keep end after this quarter; clouds lose that backlog.
  s.obligations = s.obligations.filter(o => o.quarter <= quarter || contractStands(s, o));
  s.memory[FREEZE] = s.q + param(p, 'labFundingFreezeQuarters');
  const losses = again ? {} : stakes; // written off once
  const events: EngineEvent[] = [];
  for (const [b, usd] of Object.entries(losses)) {
    s.memory[`stakeloss:${b}`] = (s.memory[`stakeloss:${b}`] ?? 0) + usd;
    events.push({ quarter, entityId: b, kind: 'write-down', reason: `Wrote off its ${fmtB(usd)} stake in ${lab}` });
  }
  return { losses, events };
}

/** After a lab failure nobody funds a new lab round for `labFundingFreezeQuarters`. */
export const fundingFrozen = (s: EngineState): boolean => labFailureOn(s) && s.q <= (s.memory[FREEZE] ?? -1);
/** A backer's written-off stakes, which count against what it can borrow. */
export const stakeLoss = (s: EngineState, id: string): number => s.memory[`stakeloss:${id}`] ?? 0;

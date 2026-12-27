// Initial engine state at a start quarter S, built only from an as-of view (no look-ahead).
//
// Rules (Phase 2):
// - Every entity gets a balance sheet. Filers (entities that file XBRL financials) are `active` once a revenue or cash
//   fact for a quarter before S is known at asOf; before that they are inactive with empty sheets. Every other entity
//   (aggregates, lenders, private companies and non-XBRL filers such as SK Hynix) is active from the start.
// - Opening stocks are the as-of facts for the quarter before S and are authoritative. When that quarter's balance
//   sheet is not yet filed at asOf, the latest fact up to `openingFactMaxStaleQuarters` older is used (noted). An entity
//   whose opening cash is not a reported fact has zero cash and is flagged in `modelled` (its outputs are modelled, not
//   actuals).
// - Debt: each loan deal drawn before S and not yet repaid at S opens as a DebtInstrument on the borrower and the
//   matching LoanAsset on the lender, with the same debt id its later interest/principal obligations use. A borrower
//   with a reported longTermDebt fact also gets one residual instrument owed to `bond-market` = reported debt − its
//   deal-based instruments, floored at 0, so reported debt equals the sum of its instruments. The residual has no stated
//   rate (priced by the finance layer), recourse to the company, and an assumed maturity `defaultLoanTermQuarters` from S.
// - Obligations: only those due at or after S (earlier ones are history, already in the reported stocks).
// - Lab shares: quarterly revenue shares among labs with a revenue fact or a press-reported revenue series known at
//   asOf (latest quarter within the staleness window). Labs without revenue data get no share while any lab has data;
//   when no lab has data, all labs get equal shares. `labShareBasis` records which rule set each share.
// - Installed GPU base: NVIDIA Data Center revenue in each of the previous `gpuEconomicLifeQuarters` quarters ÷
//   `nvidiaAspUsd`, one modelled Vintage per quarter with a known fact.
// - Market prices start at the conditions' no-data placeholders (params); the first step overwrites them from conditions.
//   Expectations start at the long-run AI spend growth for every cloud. Nothing is in the pipeline and backlog is zero.
import { NVIDIA_HYPERSCALE, OTHER_ACIE_BUYER, REPORTED_ACIE, REPORTED_HYPERSCALE } from './layers/chips';
import { yearlyCashFlowAtStart } from './credit-rating';
import { aspAt } from './supply-path';
import { tenantShares } from './tenants';
import { addQuarters } from '../data/quarters';
import type { PowerState } from './power/sites';
import type { PoliticsState } from './politics/state';
import type { Metric, QuarterKey } from '../data/schema';
import type { AsOfData, DealView } from './asof';
import { initCompetition, type Competition } from './players/lab-competition';
import { chipSpendHistory, restraintProfile, type RestraintInputs } from './players/restraint';
import { initGovernment, type fitGovernment, type GovernmentState } from './players/government';
import { loanPositions, scheduleObligations, type Obligation } from './contracts';
import { newLedger, type DebtInstrument, type Ledger, type Vintage } from './ledger';
import { param } from './params';
import type { EngineEvent, EngineParams, Grid, Theories } from './types';

export interface PipelineItem { owner: string; kind: 'gpus' | 'buildings'; units: number; costUsd: number; arrives: QuarterKey; soldIn?: QuarterKey }

/** How a lab's opening share was set: its revenue, an equal split (no lab had data), or none (no data of its own). */
export type LabShareBasis = 'revenue' | 'equal' | 'no-data';

export interface MarketState {
  labShares: Record<string, number>;
  /** Extension: the rule behind each lab share, so equal or zero shares are never read as data. */
  labShareBasis: Record<string, LabShareBasis>;
  installedGpus: Vintage[];
  backlogUnits: number;
  effectiveTokenPrice: number;
  gpuRental: number;
  gpuResale: number;
  /** Phase 4 lab competition state (players/lab-competition.ts); undefined without lab quality data. */
  competition?: Competition;
  /** Capacity TSMC (CoWoS) and SK Hynix (HBM) decided to add, in accelerators per quarter, and when it arrives. */
  capacityAdds: { supplier: 'tsmc' | 'sk-hynix'; units: number; arrives: QuarterKey }[];
}

/**
 * What the players decided this quarter (spec §8.4), read by the layers in games mode. initialPlan() is empty, which the
 * layers read as "use the phase 2 rule".
 */
export interface Plan {
  capexGrowth: Record<string, number>;
  customShare: Record<string, number>;
  cloudAction: Record<string, 'expand' | 'hold' | 'shrink'>;
  shortfall: Record<string, 'refinance' | 'sell-gpus' | 'issue-stock' | 'default'>;
  /** Market value the firm priced an equity raise at (players/debt-clouds.ts), for firms with no reported value. */
  issueValue: Record<string, number>;
  /** Keyed by obligationKey (contracts.ts); consumed when applied (applyCommitments). */
  commitment: Record<string, 'pay' | 'delay' | 'renegotiate' | 'walk'>;
  /** Agreed share of the remaining schedule for a renegotiated commitment. */
  commitmentShare: Record<string, number>;
  equityRaised: Record<string, number>;
  nvidia: {
    priceIndex: number; allocation: Record<string, number>; guarantees: Record<string, 'honour' | 'contest'>;
    investments: { customer: string; usd: number }[];
    /** Gross margin from the pricing rule (absent = the fixed nvidiaGrossMargin). */
    margin?: number;
    /** Price of the same chip against its boom level, and unsold stock written off this quarter (price-cycle.ts). */
    priceLevel?: number;
    writeOff?: number;
    /** Multiplier on NVIDIA's share of accelerator spend (below 1 after a contested guarantee). */
    trust?: number;
    /** Guarantee calls NVIDIA honours this quarter, paid NVIDIA → the guaranteed party's counterparty. */
    guaranteePayments: { dealId: string; payee: string; usd: number }[];
  };
  supplierCapacityAdds: Record<string, number>;
  /** New credit a debt-funded cloud can raise this quarter (financial accelerator); absent = phase 2 multiple of rent. */
  creditCapacity: Record<string, number>;
  exportRegime: number;
  newDeals: DealView[];
  /** Lab shares come from the competition model this quarter (set by players/lab-competition.ts). */
  labCompetition: boolean;
  trainingSpendGrowth: Record<string, number>;
}

export const initialPlan = (): Plan => ({
  capexGrowth: {}, customShare: {}, cloudAction: {}, shortfall: {}, issueValue: {}, commitment: {}, commitmentShare: {}, equityRaised: {},
  nvidia: { priceIndex: 1, allocation: {}, guarantees: {}, investments: [], guaranteePayments: [] },
  supplierCapacityAdds: {}, creditCapacity: {}, exportRegime: NaN, newDeals: [], labCompetition: false, trainingSpendGrowth: {},
});

export interface EngineState {
  grid: Grid;
  q: number; // current grid index
  ledger: Ledger;
  obligations: Obligation[];
  market: MarketState;
  expectations: Record<string, number>; // expected next-quarter AI demand growth per buyer
  pipeline: PipelineItem[];
  active: Record<string, boolean>; // entity has entered the model
  defaulted: Record<string, boolean>;
  /** What became of each failed AI lab (lab-endings.ts); absent until one fails. */
  labFates?: Record<string, import('./lab-endings').LabFate>;
  /** Extension: true when the entity's opening balances are not reported facts (outputs are modelled, not actuals). */
  modelled: Record<string, boolean>;
  /** Extension: plain-language caveats about the opening state (stale facts, placeholders, missing quarters). */
  notes: string[];
  /** Extension: entities NVIDIA has invested in or guarantees (deals known at asOf) — for customerFinancedShare. */
  nvidiaLinked: string[];
  /** Extension: entity kind by id — aggregates, lenders and governments never default. */
  kinds: Record<string, string>;
  /** Extension: values carried between quarters by the layers (e.g. last rent per cloud, expected shipments). */
  memory: Record<string, number>;
  /** This quarter's decisions (games mode); empty plan = phase 2 rules. */
  plan: Plan;
  /** Deals known so far, by id (players read their terms). */
  deals: Record<string, DealView>;
  /** Commitment outcomes applied so far, replayed whenever the schedule is rebuilt from deals. */
  commitmentLog: { key: string; quarter: QuarterKey; outcome: 'pay' | 'delay' | 'renegotiate' | 'walk'; share: number }[];
  /** US export-control history and drivers known at asOf (players/government.ts). */
  government?: GovernmentState;
  /** Fitted export-control weights, cached per theory combination. */
  govFit?: Record<string, ReturnType<typeof fitGovernment>>;
  /** Deals the model created in forecast quarters (players/deals.ts); scheduled like real deals. */
  modelDeals: DealView[];
  /** Games mode only: the theory switches (read where the schedule is rebuilt). */
  theories?: Theories;
  /** Games mode only: data-centre sites and their energisation (power/sites.ts). */
  power?: PowerState;
  /** Games mode only: each state's and the federal data-centre policy (politics/state.ts). */
  politics?: PoliticsState;
  /** Python's restraint estimates at the run's as-of date (players/restraint.ts); absent keys mean not estimated. */
  restraint?: RestraintInputs;
  /** Test and calibration hooks (run.ts Scenario); never set by the canvas. */
  scenario?: import('./run').Scenario;
  /** Events raised while players decide (hyperscaler turns), moved into the run's events after each decision step. */
  decisionEvents?: EngineEvent[];
}

/** Press-reported lab revenue series for labs without quarterly facts (mirrors the aiSpend labs in conditions.json). */
const LAB_REVENUE_SERIES: Record<string, { id: string; unit: 'USD per month' | 'USD per quarter' | 'USD per year' }> = {
  openai: { id: 'openai-revenue-quarterly-reported', unit: 'USD per quarter' },
  gemini: { id: 'gemini-revenue-quarterly-estimate', unit: 'USD per quarter' },
  spacex: { id: 'grok-revenue-quarterly-estimate', unit: 'USD per quarter' }, // Grok only, not SpaceX's other AI sales
};
const MONTHS_PER_QUARTER = 3;
const QUARTERS_PER_YEAR = 4;
const NVIDIA = 'nvidia';
/** The cash-funded hyperscalers (layers/clouds.ts CASH_FUNDED), whose restraint reference figures are read here. */
const CASH_FUNDED_IDS = ['microsoft', 'alphabet', 'amazon', 'meta'];
const DATA_CENTER = 'Data Center';
const RESIDUAL_LENDER = 'bond-market';

/** Calendar quarter of an ISO date. */
function dateQuarter(iso: string): QuarterKey {
  return `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / MONTHS_PER_QUARTER) + 1}`;
}

/** Deal parties enter the model once a deal naming them is known (their rows are then flagged modelled). */
export function activateDealParties(s: Pick<EngineState, 'obligations' | 'active'>): void {
  for (const o of s.obligations) for (const id of [o.payer, o.payee]) if (s.active[id] === false) s.active[id] = true;
}

export function initState(data: AsOfData, params: EngineParams, grid: Grid, start: QuarterKey): EngineState {
  const q = grid.idx(start);
  const prev = addQuarters(start, -1);
  const maxStale = param(params, 'openingFactMaxStaleQuarters');
  const notes: string[] = [];
  const ids = data.entities.map(e => e.id);
  const ledger = newLedger(ids);
  const has = (id: string) => Object.hasOwn(ledger.sheets, id);

  /** Latest known fact for the quarter before S, or up to maxStale quarters older. */
  const opening = (id: string, metric: Metric) => {
    for (let k = 0; k <= maxStale; k++) {
      const f = data.fact(id, metric, addQuarters(prev, -k));
      if (f) return f;
    }
    return undefined;
  };
  // Filers enter at their first known revenue or cash fact before S (searched from the grid start, or the staleness
  // window when S is near the grid start).
  const searchFrom = [grid.quarters[0], addQuarters(prev, -maxStale)].sort()[0];
  const enteredBy = (id: string) => {
    for (let x = prev; x >= searchFrom; x = addQuarters(x, -1)) {
      if (data.fact(id, 'revenue', x) || data.fact(id, 'cash', x)) return true;
    }
    return false;
  };

  const active: Record<string, boolean> = {};
  const modelled: Record<string, boolean> = {};
  const defaulted: Record<string, boolean> = {};
  for (const e of data.entities) {
    // Gemini is a product line that exists in the model only through its sales estimate, so it enters when that is known.
    active[e.id] = e.id === 'gemini' ? data.series(LAB_REVENUE_SERIES.gemini.id).length > 0 : e.xbrl ? enteredBy(e.id) : true;
    defaulted[e.id] = false;
    const cash = active[e.id] ? opening(e.id, 'cash') : undefined;
    modelled[e.id] = cash === undefined;
    if (cash) {
      ledger.sheets[e.id].cash = cash.value;
      if (cash.quarter !== prev) notes.push(`${e.id}: opening cash is the ${cash.quarter} balance sheet; no ${prev} cash fact was known at ${data.asOf}.`);
    }
  }

  // Opening debt: deal loans outstanding at S, then a residual for reported debt.
  for (const p of loanPositions(data.deals, params)) {
    if (p.drawQuarter >= start || p.repayQuarter < start) continue;
    for (const id of [p.lender, p.borrower]) if (!has(id)) throw new Error(`loan ${p.debtId}: unknown entity ${id}`);
    const d: DebtInstrument = { id: p.debtId, lenderId: p.lender, principal: p.principal, maturity: p.repayQuarter,
      recourse: p.recourse, dealId: p.dealId };
    if (p.ratePerQuarter !== undefined) d.ratePerQuarter = p.ratePerQuarter;
    ledger.sheets[p.borrower].debt.push(d);
    ledger.sheets[p.lender].loansReceivable.push({ debtId: p.debtId, borrowerId: p.borrower, principal: p.principal });
  }
  const residualMaturity = addQuarters(start, param(params, 'defaultLoanTermQuarters') - 1);
  for (const id of ids) {
    if (!active[id]) continue;
    const reported = opening(id, 'longTermDebt');
    if (!reported) continue;
    const sheet = ledger.sheets[id];
    const fromDeals = sheet.debt.reduce((s, d) => s + d.principal, 0);
    const residual = reported.value - fromDeals;
    if (reported.quarter !== prev) notes.push(`${id}: opening debt is the ${reported.quarter} balance sheet; no ${prev} debt fact was known at ${data.asOf}.`);
    if (residual < 0) {
      notes.push(`${id}: deal loans outstanding at ${start} (${fromDeals} USD) exceed reported debt (${reported.value} USD); no residual instrument.`);
      continue;
    }
    if (residual === 0) continue;
    if (!has(RESIDUAL_LENDER)) throw new Error(`residual debt of ${id} needs a ${RESIDUAL_LENDER} entity`);
    const debtId = `reported-debt:${id}`;
    sheet.debt.push({ id: debtId, lenderId: RESIDUAL_LENDER, principal: residual, maturity: residualMaturity, recourse: 'recourse' });
    ledger.sheets[RESIDUAL_LENDER].loansReceivable.push({ debtId, borrowerId: id, principal: residual });
  }

  const obligations = scheduleObligations(data.deals, grid, params).filter(o => o.quarter >= start);

  // Lab shares.
  // AI app companies (group 'ai-apps') buy model access from the labs; they never take a frontier-lab share.
  const labs = data.entities.filter(e => e.layer === 'labs' && e.group !== 'ai-apps' && active[e.id]).map(e => e.id);
  const window = new Set(Array.from({ length: maxStale + 1 }, (_, k) => addQuarters(prev, -k)));
  const labRevenue = (id: string): number | undefined => {
    const f = opening(id, 'revenue');
    if (f) return f.value;
    const spec = LAB_REVENUE_SERIES[id];
    if (!spec) return undefined;
    const pts = data.series(spec.id).filter(p => window.has(dateQuarter(p.date)));
    if (pts.length === 0) return undefined;
    const latest = pts.map(p => dateQuarter(p.date)).sort().at(-1)!;
    const inQ = pts.filter(p => dateQuarter(p.date) === latest);
    const mean = inQ.reduce((s, p) => s + p.value, 0) / inQ.length;
    return spec.unit === 'USD per month' ? mean * MONTHS_PER_QUARTER : spec.unit === 'USD per quarter' ? mean : mean / QUARTERS_PER_YEAR;
  };
  const revenues = new Map(labs.map(id => [id, labRevenue(id)]));
  const openingLabRevenue = Object.fromEntries([...revenues].flatMap(([id, r]) => (r !== undefined && r > 0 ? [[`rev:${id}`, r]] : [])));
  const total = [...revenues.values()].reduce<number>((s, v) => s + (v ?? 0), 0);
  const labShares: Record<string, number> = {};
  const labShareBasis: Record<string, LabShareBasis> = {};
  for (const id of labs) {
    const r = revenues.get(id);
    if (total > 0) {
      labShares[id] = r !== undefined && r > 0 ? r / total : 0;
      labShareBasis[id] = r !== undefined && r > 0 ? 'revenue' : 'no-data';
    } else {
      labShares[id] = 1 / labs.length;
      labShareBasis[id] = 'equal';
    }
  }
  if (labs.length > 0 && total === 0) notes.push(`No lab revenue was public by ${data.asOf}: labs start with equal shares (modelled).`);
  else {
    const none = labs.filter(id => labShareBasis[id] === 'no-data');
    if (none.length) notes.push(`Labs without revenue data start with no share: ${none.join(', ')}.`);
  }

  // Installed GPU base.
  const life = param(params, 'gpuEconomicLifeQuarters');
  const installedGpus: Vintage[] = [];
  let missing = 0;
  for (let k = life; k >= 1; k--) {
    const vq = addQuarters(start, -k);
    const f = data.fact(NVIDIA, 'segmentRevenue', vq, DATA_CENTER);
    if (f) installedGpus.push({ quarter: vq, units: f.value / aspAt(params, vq), costUsd: f.value, modelled: true });
    else missing++;
  }
  notes.push(`Installed GPU base at ${start} is a modelled estimate: NVIDIA Data Center revenue over the previous ${life} quarters ÷ the ASP of each vintage quarter`
    + (missing ? ` (${missing} of ${life} quarters had no known Data Center revenue and add nothing).` : '.'));

  const expectations: Record<string, number> = {};
  for (const e of data.entities) if (e.layer === 'cloud') expectations[e.id] = param(params, 'aiSpendLongRunQuarterlyGrowth');
  // Each cloud's last reported quarterly capex anchors its capex momentum (memory key `capex:<id>`).
  // Company guidance is never read here: it is shown for comparison only (owner decision 2026-12-22).
  const memory: Record<string, number> = {};
  for (const e of data.entities) {
    if (e.layer !== 'cloud') continue;
    const f = opening(e.id, 'capex');
    if (f) memory[`capex:${e.id}`] = f.value;
    // Non-AI operating cash flow available to fund AI capex: reported operating cash flow less the non-AI share of
    // reported capex (memory key `corecash:<id>`), held flat. Only the cash-funded clouds get it (clouds layer).
    const ocf = opening(e.id, 'operatingCashFlow');
    if (ocf) memory[`corecash:${e.id}`] = Math.max(0, ocf.value - (f?.value ?? 0) * (1 - param(params, 'hyperscalerAiCapexShare')));
    Object.assign(memory, financialProfile(data, e.id, prev), yearlyCashFlowAtStart(data, e.id, prev));
    if (CASH_FUNDED_IDS.includes(e.id)) {
      Object.assign(memory, restraintProfile(data, e.id, prev, param(params, 'hyperscalerAiCapexShare')));
      Object.assign(memory, chipSpendHistory(data, e.id, prev,
        param(params, 'hyperscalerAiCapexShare') * param(params, 'chipShareOfAiCapex'), param(params, 'gpuEconomicLifeQuarters') + 4));
    }
  }

  return {
    grid, q, ledger, obligations,
    market: {
      labShares, labShareBasis, installedGpus, backlogUnits: 0, capacityAdds: [],
      competition: initCompetition(data, labShares, Object.fromEntries(Object.entries(openingLabRevenue).map(([k, v]) => [k.slice(4), v])), params),
      effectiveTokenPrice: param(params, 'tokenPriceIndexBase'),
      gpuRental: param(params, 'gpuRentalNoDataUsdPerGpuHour'),
      gpuResale: param(params, 'gpuResaleNoDataFraction'),
    },
    expectations, pipeline: [], active, defaulted, modelled, notes,
    nvidiaLinked: nvidiaLinkedEntities(data),
    kinds: Object.fromEntries(data.entities.map(e => [e.id, e.kind])),
    memory: { ...memory, ...openingLabRevenue, ...nvidiaMarginHistory(data, grid, start), ...reportedBuyerMix(data, start, maxStale), ...tenantShares(data) },
    plan: initialPlan(),
    deals: Object.fromEntries(data.deals.map(d => [d.id, d])),
    commitmentLog: [],
    government: initGovernment(data, grid, start),
    restraint: { asOf: data.asOf, demand: data.estimates?.demand?.[data.asOf], investor: data.estimates?.investor?.[data.asOf],
      equity: data.estimates?.equity?.[data.asOf] },
    modelDeals: [],
  };
}

/** Payees of NVIDIA equity deals and parties to deals NVIDIA guarantees, among deals known at asOf. */
export function nvidiaLinkedEntities(data: AsOfData): string[] {
  const linked = new Set<string>();
  for (const d of data.deals) {
    if (d.statusAsOf === 'cancelled' || d.statusAsOf === 'replaced') continue;
    if (d.payers.includes('nvidia') && d.types.includes('equity')) d.payees.forEach(x => linked.add(x));
    if (d.guarantors.includes('nvidia')) [...d.payers, ...d.payees].filter(x => x !== 'nvidia').forEach(x => linked.add(x));
  }
  return [...linked].sort();
}

const LEVERAGE_QUARTERS = 8;
const FCF_QUARTERS = 4;

/**
 * Players' reference figures from facts known at asOf for quarters up to `last` (memory keys, phase 4):
 * `levtarget:<id>` average debt / yearly operating cash flow over the last 8 reported quarters; `q:<id>` latest public
 * float / book equity; `fcfm:<id>` (operating cash flow − capex) / revenue over the last 4 reported quarters; `ocf:<id>` the last quarter's
 * operating cash flow; `float:<id>` the latest public float (market value of non-affiliate shares); `revyoy:<id>` revenue growth over the last 4 quarters.
 * A key is left out when its facts are missing.
 */
export function financialProfile(data: AsOfData, id: string, last: QuarterKey): Record<string, number> {
  const out: Record<string, number> = {};
  const v = (m: Metric, q: QuarterKey) => data.fact(id, m, q)?.value;
  const lev: number[] = [];
  let fcf = 0, rev = 0, n = 0;
  for (let k = 0; k < LEVERAGE_QUARTERS; k++) {
    const q = addQuarters(last, -k);
    const debt = v('longTermDebt', q), ocf = v('operatingCashFlow', q);
    if (debt !== undefined && ocf !== undefined && ocf > 0) lev.push(debt / (QUARTERS_PER_YEAR * ocf));
    if (k < FCF_QUARTERS) {
      const r = v('revenue', q), cx = v('capex', q);
      if (r !== undefined && ocf !== undefined && cx !== undefined && r > 0) { fcf += ocf - cx; rev += r; n++; }
    }
  }
  const ocf0 = v('operatingCashFlow', last);
  // Reported, whole-company operating cash flow (kept apart from the modelled, AI-only `ocf:<id>` the finance layer
  // writes each quarter, so a cloud's non-AI business is not forgotten after the first quarter).
  if (ocf0 !== undefined) out[`ocf0:${id}`] = ocf0;
  const eq = v('bookEquity', last);
  if (eq !== undefined && eq > 0) out[`equity:${id}`] = eq;
  const rev0 = v('revenue', last), rev4 = v('revenue', addQuarters(last, -4));
  if (rev0 !== undefined && rev4 !== undefined && rev4 > 0) out[`revyoy:${id}`] = rev0 / rev4 - 1;
  if (lev.length) out[`levtarget:${id}`] = lev.reduce((a, b) => a + b, 0) / lev.length;
  if (n > 0) out[`fcfm:${id}`] = fcf / rev;
  for (let k = 0; k < LEVERAGE_QUARTERS; k++) {
    const q = addQuarters(last, -k), pf = v('publicFloat', q);
    if (pf === undefined) continue;
    for (let j = k; j < k + LEVERAGE_QUARTERS; j++) {
      const be = v('bookEquity', addQuarters(last, -j));
      if (be !== undefined && be > 0) { out[`q:${id}`] = pf / be; break; }
    }
    out[`float:${id}`] = pf;
    break;
  }
  return out;
}

/**
 * Games mode (review I4): each operating cloud opens with its share of the installed GPU fleet on its books, so lenders
 * see collateral from the first quarter. The fleet is split in proportion to each cloud's opening AI capex. Not used in
 * rules mode, whose phase 2 baseline depreciates only GPUs bought during the run.
 */
export function seedCloudVintages(s: EngineState, clouds: readonly string[]): void {
  const weight = Object.fromEntries(clouds.filter(c => s.active[c] !== false && s.ledger.sheets[c])
    .map(c => [c, Math.max(0, s.memory[`capex:${c}`] ?? 0)]));
  const total = Object.values(weight).reduce((a, b) => a + b, 0);
  if (total <= 0) return;
  // With a reported NVIDIA buyer mix, the hyperscalers together hold at most their reported share of the fleet; the rest
  // belongs to the added buyers. Today's share stands in for the older quarters (assumption).
  const hyper = Object.entries(weight).reduce((t, [c, w]) => (NVIDIA_HYPERSCALE.includes(c) ? t + w : t), 0) / total;
  const scale = hyper > 0 ? Math.min(1, (s.memory['nv:hyperscaleShare'] ?? 1) / hyper) : 1;
  const held = Object.entries(weight).map(([c, w]) => [c, NVIDIA_HYPERSCALE.includes(c) ? w * scale : w] as const);
  const rest = total - held.reduce((t, [, w]) => t + w, 0);
  if (scale < 1 && s.ledger.sheets[OTHER_ACIE_BUYER]) held.push([OTHER_ACIE_BUYER, rest]);
  for (const [c, w] of held) {
    if (w <= 0) continue;
    for (const v of s.market.installedGpus)
      s.ledger.sheets[c].chipVintages.push({ quarter: v.quarter, units: (v.units * w) / total, costUsd: (v.costUsd * w) / total, modelled: true });
  }
}

/**
 * `nv:hyperscaleShare`: Hyperscale's share of NVIDIA's reported Data Center sales, from the latest quarter up to the
 * start whose split was public at asOf. A share only: it sets today's buyer mix (layers/chips.ts), never size or growth.
 */
function reportedBuyerMix(data: AsOfData, start: QuarterKey, maxStale: number): Record<string, number> {
  for (let k = 0; k <= maxStale + 1; k++) {
    const q = addQuarters(start, -k);
    const h = data.fact(NVIDIA, 'segmentRevenue', q, REPORTED_HYPERSCALE), a = data.fact(NVIDIA, 'segmentRevenue', q, REPORTED_ACIE);
    if (h && a && h.value + a.value > 0) return { 'nv:hyperscaleShare': h.value / (h.value + a.value) };
  }
  return {};
}

const MARGIN_FROM = '2023Q1';

/** `nv:meanMargin`: NVIDIA's average reported gross margin from 2023Q1 to the quarter before S, as known at asOf (the
 *  pricing rule's anchor, phase 4). Left out when no quarter has both revenue and gross profit. */
export function nvidiaMarginHistory(data: AsOfData, grid: Grid, start: QuarterKey): Record<string, number> {
  const m: number[] = [];
  for (const q of grid.quarters) {
    if (q < MARGIN_FROM || q >= start) continue;
    const r = data.fact(NVIDIA, 'revenue', q)?.value, g = data.fact(NVIDIA, 'grossProfit', q)?.value;
    if (r && g !== undefined && r > 0) m.push(g / r);
  }
  const out: Record<string, number> = m.length ? { 'nv:meanMargin': m.reduce((a, b) => a + b, 0) / m.length } : {};
  // NVIDIA Data Center revenue in the quarter before S: a quarter of the orders a guarantee's trust protects.
  const dc = data.fact(NVIDIA, 'segmentRevenue', addQuarters(start, -1), DATA_CENTER);
  if (dc) out['nv:dc'] = dc.value;
  return out;
}

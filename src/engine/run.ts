// One-path runner (spec §8.6): history quarters from actuals, then each simulated quarter runs
// demand → clouds → chips → finance. Deterministic; deals enter only once announced (rolling knowledge).
import type { QuarterKey } from '../data/schema';
import { asOfView, type AsOfData, type BuildData } from './asof';
import { buildConditions } from './conditions';
import { decide } from './decide';
import { RULES_MODE } from './decisions';
import { rescheduleCommitment, scheduleObligations } from './contracts';
import { applyLabFates, contractStands, cutContracts, reopenLabs, type LabEnding } from './lab-endings';
import { realisationFactors } from './players/deals';
import { param } from './params';
import { energisedMw, initPower, pipelineMw, powerStep } from './power/sites';
import { initPolitics } from './politics/state';
import { stepHeldPower } from './politics/capacity';
import { applyPolicyChanges, holdPaused, localStep, politicsQuarter } from './politics/effects';
import { makeGrid } from './grid';
import { activateDealParties, initState, seedCloudVintages, type EngineState } from './init';
import { OTHER_ACIE_BUYER, REPORTED_ACIE, REPORTED_HYPERSCALE, stepChips } from './layers/chips';
import { CLOUDS, stepClouds } from './layers/clouds';
import { applyPanic, ownConditions, panicOn } from './panic';
import { stepDemand } from './layers/demand';
import { applyCommitments, stepFinance } from './layers/finance';
import type { Conditions, DecisionRecord, EngineEvent, EngineParams, EntityQuarter, Flow, NvidiaQuarter, PowerQuarter, RunResult, Theories } from './types';

export interface EngineInput {
  build: BuildData;
  params: EngineParams;
  conditions?: Conditions; // default: buildConditions(asOfView(build, asOf), grid, asOf)
  asOf: string;
  start: QuarterKey;
  end?: QuarterKey;
  dealsKnownUntil?: string; // default asOf
  theories?: Theories; // default rules mode (phase 2 behaviour)
  /** Tests and calibration only (restraint design §6), never set by the canvas: see Scenario. */
  scenario?: Scenario;
}

/**
 * Test and calibration hooks (restraint design 2026-12-19 §6). Never set by the canvas or any shipped run.
 * signalFloor: every warning sign reads at least `value` (0–1) up to and including quarter `until` (always, if absent).
 * demandScale: the labs' compute need is multiplied by `factor` from quarter `from` on (a demand surprise).
 * spendScale: what customers spend on AI is multiplied by `factor` from quarter `from` on (labs lose the revenue too).
 * nationalPause: no new US data centre is connected for that many quarters (politics/capacity.ts).
 * labFailure: the lab fails in that quarter whatever its finances (bust.ts) and ends as `ending` (lab-endings.ts; default 'shrinks').
 */
export interface Scenario {
  signalFloor?: { value: number; until?: QuarterKey };
  demandScale?: { from: QuarterKey; factor: number };
  spendScale?: { from: QuarterKey; factor: number };
  labFailure?: { lab: string; quarter: QuarterKey; ending?: LabEnding };
  nationalPause?: { from: QuarterKey; quarters: number };
}

const NVIDIA = 'nvidia';
/** Everyone whose GPUs draw on the grid: the clouds, plus the NVIDIA buyers the model has no company for. */
const POWER_USERS: readonly string[] = [...CLOUDS, OTHER_ACIE_BUYER];

/** Last calendar day of a quarter, e.g. 2026Q1 → 2026-03-31. */
function quarterEnd(q: QuarterKey): string {
  const y = q.slice(0, 4);
  return { 1: `${y}-03-31`, 2: `${y}-06-30`, 3: `${y}-09-30`, 4: `${y}-12-31` }[Number(q[5]) as 1 | 2 | 3 | 4];
}

function emptyEntityQuarter(quarter: QuarterKey): EntityQuarter {
  return { quarter, revenue: 0, operatingCost: 0, capex: 0, operatingCashFlow: 0, netIncome: 0, cash: 0, debt: 0,
    equityRaised: 0, minsky: 'hedge', defaulted: false, modelled: true };
}

/** A history quarter from reported facts; modelled when the entity reported nothing for it. */
function actualEntityQuarter(data: AsOfData, id: string, quarter: QuarterKey): EntityQuarter {
  const v = (m: Parameters<AsOfData['fact']>[1]) => data.fact(id, m, quarter)?.value;
  const revenue = v('revenue');
  const row = emptyEntityQuarter(quarter);
  if (revenue === undefined && v('cash') === undefined) return row;
  return { ...row, revenue: revenue ?? 0, capex: v('capex') ?? 0, operatingCashFlow: v('operatingCashFlow') ?? 0,
    netIncome: v('netIncome') ?? 0, cash: v('cash') ?? 0, debt: v('longTermDebt') ?? 0, modelled: false };
}

function actualNvidiaQuarter(data: AsOfData, quarter: QuarterKey): NvidiaQuarter {
  const f = (m: Parameters<AsOfData['fact']>[1], seg?: string) => data.fact(NVIDIA, m, quarter, seg)?.value ?? 0;
  return { quarter, revenue: f('revenue'), dataCenter: f('segmentRevenue', 'Data Center'),
    hyperscale: f('segmentRevenue', REPORTED_HYPERSCALE), aiCloudsEnterprise: f('segmentRevenue', REPORTED_ACIE),
    edge: 0, physicalAi: 0, grossMargin: 0, netIncome: f('netIncome'), eps: f('epsDiluted'), unitsShipped: 0,
    supplyShortfallUnits: 0, customerFinancedShare: 0 };
}

/** Latest known NVIDIA diluted share count (for EPS); undefined when none is known. */
function latestShares(data: AsOfData, grid: { quarters: QuarterKey[] }, before: number): number | undefined {
  for (let i = before; i >= 0; i--) {
    const f = data.fact(NVIDIA, 'dilutedShares', grid.quarters[i]);
    if (f) return f.value;
  }
  return undefined;
}

/**
 * Re-schedule obligations from quarter index qi onward with deals known by `knownDate`. A loan deal whose draw is
 * already in the past is left out entirely (its debt, if any, is in reported balances), so repayments never target a
 * loan the ledger does not hold.
 */
export function refreshObligations(s: EngineState, build: BuildData, params: EngineParams, knownDate: string, qi: number): void {
  const now = s.grid.quarters[qi];
  const view = asOfView(build, knownDate);
  const deals = [...view.deals, ...s.modelDeals];
  // Games mode: announced deals are discounted by their track record (players/deals.ts).
  const factors = s.theories ? realisationFactors(view, s.theories, params).factors : {};
  let all = scheduleObligations(deals, s.grid, params, factors);
  // Commitments already delayed, renegotiated or walked away from stay that way when the schedule is rebuilt (replayed
  // before past quarters are dropped, so a payment delayed into this quarter survives).
  for (const c of s.commitmentLog) all = rescheduleCommitment(all, c.key, c.quarter, c.outcome, c.share, param(params, 'delayPenaltyRate'), s.grid);
  const pastDraw = new Set(all.filter(o => o.kind === 'loan-draw' && o.quarter < now).map(o => o.dealId));
  const opening = new Set(s.obligations.map(o => o.dealId));
  s.obligations = all.filter(o => o.quarter >= now && !(pastDraw.has(o.dealId) && !opening.has(o.dealId))
    && contractStands(s, o));
  s.deals = Object.fromEntries(deals.map(d => [d.id, d]));
  activateDealParties(s);
}

export function runOnePath(input: EngineInput): RunResult {
  const grid = makeGrid();
  const { build, params, asOf, start } = input;
  const endIdx = grid.idx(input.end ?? grid.quarters[grid.quarters.length - 1]);
  const startIdx = grid.idx(start);
  const data = asOfView(build, asOf);
  let conditions = input.conditions ?? buildConditions(data, grid, asOf, { params });
  const slump = input.scenario?.spendScale;
  if (slump) conditions = { ...conditions, aiSpend: { ...conditions.aiSpend,
    values: conditions.aiSpend.values.map((v, i) => (grid.quarters[i] >= slump.from ? v * slump.factor : v)) } };
  const knownUntil = input.dealsKnownUntil ?? asOf;
  const s = initState(data, params, grid, start);
  if (input.scenario) s.scenario = input.scenario;
  activateDealParties(s);

  const ids = data.entities.map(e => e.id);
  const entities: Record<string, EntityQuarter[]> = Object.fromEntries(ids.map(id => [id, [] as EntityQuarter[]]));
  const nvidia: NvidiaQuarter[] = [];
  const flows: Flow[] = [];
  const events: EngineEvent[] = [];
  const decisions: DecisionRecord[] = [];
  const theories = input.theories ?? RULES_MODE;
  const invariantErrors: string[] = [];
  let power: Record<string, PowerQuarter[]> | undefined;
  const politicsLog: import('./types').PoliticsQuarter[] = [];
  if (theories.decisionsMode === 'games') {
    seedCloudVintages(s, CLOUDS);
    s.theories = theories;
    s.power = initPower(data, s, params, POWER_USERS);
    s.politics = initPolitics(data, start);
    power = Object.fromEntries(CLOUDS.map(c => [c, [] as PowerQuarter[]]));
    const { factors } = realisationFactors(data, theories, params);
    s.obligations = s.obligations.map(o => (Object.hasOwn(factors, o.dealId) ? { ...o, amountUsd: o.amountUsd * factors[o.dealId] } : o));
  }

  for (let i = 0; i < startIdx; i++) {
    const q = grid.quarters[i];
    for (const id of ids) entities[id].push(actualEntityQuarter(data, id, q));
    nvidia.push(actualNvidiaQuarter(data, q));
  }

  const shares = latestShares(data, grid, startIdx - 1);
  if (panicOn(s)) conditions = ownConditions(conditions);
  let knownDate = asOf;
  for (let i = startIdx; i < grid.quarters.length; i++) {
    const q = grid.quarters[i];
    if (i > endIdx) {
      for (const id of ids) entities[id].push(emptyEntityQuarter(q));
      nvidia.push({ ...actualNvidiaQuarter(data, q), revenue: 0, netIncome: 0, eps: 0 });
      continue;
    }
    s.q = i;
    applyPanic(s, conditions, params);
    reopenLabs(s);
    const next = [quarterEnd(q), knownUntil].sort()[0];
    if (next > knownDate) { knownDate = next; refreshObligations(s, build, params, knownDate, i); }

    if (s.politics) for (const e of applyPolicyChanges(s)) events.push(e);
    if (s.power) powerStep(s, data, params, POWER_USERS);
    for (const d of decide(s, conditions, params, theories)) decisions.push(d);
    for (const e of s.decisionEvents ?? []) events.push(e);
    s.decisionEvents = [];
    if (s.politics) { holdPaused(s); for (const e of localStep(s, params)) events.push(e);
      const np = input.scenario?.nationalPause, at = np ? grid.idx(np.from) : 0;
      stepHeldPower(s, conditions, params, np !== undefined && s.q >= at && s.q < at + np.quarters);
      politicsLog.push(politicsQuarter(s, params)); }
    applyCommitments(s, params); // before the clouds layer counts this quarter's contracted rent
    const demand = stepDemand(s, conditions, params);
    const surprise = s.scenario?.demandScale;
    if (surprise && q >= surprise.from)
      for (const lab of Object.keys(demand.computeNeedUsd)) demand.computeNeedUsd[lab] *= surprise.factor;
    applyLabFates(s, demand, params);
    cutContracts(s, demand, params);
    const clouds = stepClouds(s, demand, conditions, params);
    const chips = stepChips(s, clouds, conditions, params);
    const fin = stepFinance(s, [...demand.flows, ...clouds.flows, ...chips.flows], params,
      { newLoans: clouds.newLoans, creditSpread: conditions.creditSpread.values[i], riskFree: conditions.riskFree.values[i],
        gpuResale: conditions.gpuResale.values[i] });

    for (const id of ids) entities[id].push(fin.entityQuarters[id] ?? emptyEntityQuarter(q));
    const netIncome = fin.entityQuarters[NVIDIA]?.netIncome ?? 0;
    nvidia.push({ quarter: q, ...chips.nvidia, physicalAi: demand.physicalAiSpend,
      revenue: chips.nvidia.revenue + demand.physicalAiSpend, netIncome, eps: shares ? netIncome / shares : 0 });
    for (const fl of fin.flows) flows.push(fl);
    for (const e of [...clouds.events, ...chips.events, ...fin.events]) events.push(e);
    if (power) for (const c of CLOUDS) power[c].push({ quarter: q, contractedMw: pipelineMw(s, c), energisedMw: energisedMw(s, c, i),
      strandedUnits: s.memory[`stranded:${c}`] ?? 0 });
    for (const e of fin.invariantErrors) invariantErrors.push(e);
  }

  return { grid, flows, entities, nvidia, events, decisions, invariantErrors, asOf, start, ...(power ? { power } : {}), ...(politicsLog.length ? { politics: politicsLog } : {}) };
}

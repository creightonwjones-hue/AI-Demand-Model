// Clouds layer (spec §8.3): labs rent compute (contracts first), clouds set AI capex by extrapolating rent growth
// (Sterman overshoot), bounded by funds; debt-funded clouds borrow while credit is open.
import type { EngineState } from '../init';
import { newLoanPct, otherBusinessCash, shutOut } from '../credit-rating';
import { theoryOn } from '../decisions';
import { anchorOn, demandMeasured, noteDemand } from '../demand-pull';
import { tenantFactor } from '../tenants';
import { kalmanStep } from '../games';
import { growthCap, movedToBuyer, splitOpenNeed, upForGrabs } from '../lab-endings';
import { param } from '../params';
import { acceleratorsFor, cloudUnits, energisedMw, mwFor, pipelineMw } from '../power/sites';
import type { Conditions, EngineEvent, EngineParams, Flow } from '../types';
import type { DemandOut } from './demand';

export const CASH_FUNDED = ['microsoft', 'alphabet', 'amazon', 'meta'] as const;
export const DEBT_FUNDED = ['oracle', 'coreweave', 'nebius', 'lambda'] as const;
const CORE_CASH_PAYER = 'rest-of-economy';
export const CLOUDS: readonly string[] = [...CASH_FUNDED, ...DEBT_FUNDED];
const DEFAULT_LENDER = 'private-credit-other';
/** Capex growth of a debt-funded cloud's expand / hold / shrink choice. */
export const ACTION_GROWTH = { expand: 0.2, hold: 0, shrink: -0.2 } as const;
const BUILDINGS_PAYEE = 'construction-and-power';
/** Labs that belong to a firm with its own data centres: Gemini runs on Google's; Grok on SpaceX's, which are not a cloud in the model. */
export const IN_HOUSE: Readonly<Record<string, string | undefined>> = { gemini: 'alphabet', spacex: undefined };
export const runsInHouse = (lab: string): boolean => Object.hasOwn(IN_HOUSE, lab);
const PCT = 100;
const QUARTERS_PER_YEAR = 4;

/** A new loan a cloud draws this quarter; the finance layer books it with drawLoan. */
export interface NewLoan { borrower: string; lender: string; amountUsd: number; ratePerQuarter: number }

export interface CloudsOut {
  rentByCloud: Record<string, number>;
  aiCapexByCloud: Record<string, number>;
  chipBudgetByCloud: Record<string, number>;
  buildingsCapexByCloud: Record<string, number>;
  newLoans: NewLoan[];
  flows: Flow[];
  /** Games mode: clouds with GPUs but no energised power for some of them (Step A). */
  events: EngineEvent[];
}

/** Each cloud's share of installed capacity (chip vintages at cost); equal shares when nobody has any yet. */
/** A cloud that has entered the model and has not defaulted. */
export const operating = (s: EngineState, c: string) => s.active[c] !== false && !s.defaulted[c];

/**
 * Share of a cloud's GPUs (bought within their economic life) that have energised power this quarter (Step A, games
 * mode). 1 in rules mode, and for a cloud with no GPUs. The rest are stranded: they earn no rent.
 */
export function usableShare(s: EngineState, cloud: string, p: EngineParams): number {
  if (!s.power) return 1;
  const units = cloudUnits(s, cloud, p);
  if (units <= 0) return 1;
  return Math.min(1, acceleratorsFor(energisedMw(s, cloud, s.q), p) / units);
}

function capacityShares(s: EngineState, usable: Record<string, number>): Record<string, number> {
  // Only clouds in the model (active, not defaulted) take uncontracted rent, in proportion to their usable capacity.
  const open = CLOUDS.filter(c => operating(s, c));
  const w = Object.fromEntries(open.map(c => [c, (s.ledger.sheets[c]?.chipVintages ?? []).reduce((a, v) => a + v.costUsd, 0) * usable[c]]));
  const tot = Object.values(w).reduce((a, b) => a + b, 0);
  return Object.fromEntries(CLOUDS.map(c => [c, !open.includes(c) ? 0 : tot > 0 ? w[c] / tot : 1 / open.length]));
}

export function stepClouds(s: EngineState, d: DemandOut, c: Conditions, p: EngineParams): CloudsOut {
  const qi = s.q;
  const quarter = s.grid.quarters[qi];
  const rentByCloud: Record<string, number> = Object.fromEntries(CLOUDS.map(x => [x, 0]));
  const flows: Flow[] = [];
  const events: EngineEvent[] = [];
  const usable = Object.fromEntries(CLOUDS.map(c => [c, usableShare(s, c, p)]));
  const shares = capacityShares(s, usable);
  const undelivered: Record<string, number> = {};
  // Games mode: contracted rent is delivered (and paid) only on the payee's usable share; the rest of the need goes
  // back to the lab's uncontracted compute, rented from clouds that have power.
  if (s.power) for (const o of s.obligations) {
    if (o.quarter !== quarter || o.kind !== 'compute-rent' || !(o.payee in rentByCloud) || usable[o.payee] >= 1) continue;
    undelivered[o.payee] = (undelivered[o.payee] ?? 0) + o.amountUsd * (1 - usable[o.payee]);
    o.amountUsd *= usable[o.payee];
  }

  // 1. Rent: contracted clouds first (paid as obligations by the finance layer), remainder by capacity share.
  let needAll = 0, leftAll = 0;
  for (const [lab, need] of Object.entries(d.computeNeedUsd)) {
    let left = need, elsewhere = 0;
    const moved = movedToBuyer(s, lab, p);
    needAll += Math.max(0, need);
    for (const o of s.obligations) {
      if (left <= 0) break;
      if (o.quarter !== quarter || o.payer !== lab || o.kind !== 'compute-rent' || !(o.payee in rentByCloud)) continue;
      const take = Math.min(left, o.amountUsd);
      rentByCloud[o.payee] += take;
      left -= take;
      if (o.payee !== moved?.buyer) elsewhere += take;
    }
    const split = splitOpenNeed(moved, left, elsewhere);
    if (runsInHouse(lab)) { // never up for grabs
      const home = IN_HOUSE[lab];
      if (left <= 0) continue;
      if (home && operating(s, home)) {
        rentByCloud[home] += left;
        flows.push({ quarter, from: lab, to: home, amountUsd: left, kind: 'compute-rent', label: 'Uses own data centres' });
      } else flows.push({ quarter, from: lab, to: BUILDINGS_PAYEE, amountUsd: left, kind: 'operating-cost', label: 'Runs own data centres' });
      continue;
    }
    leftAll += upForGrabs(s, lab, need, Math.max(0, split.open), p);
    if (left <= 0) continue;
    for (const cloud of CLOUDS) {
      const amount = split.open * shares[cloud] + (cloud === moved?.buyer ? split.buyer : 0);
      if (amount <= 0) continue;
      rentByCloud[cloud] += amount;
      flows.push({ quarter, from: lab, to: cloud, amountUsd: amount, kind: 'compute-rent', label: 'Rents compute' });
    }
  }

  // Share of the labs' compute need not under contract this quarter (hyperscaler restraint: contestedness).
  if (needAll > 0) s.memory.uncontracted = leftAll / needAll;
  noteDemand(s, c, needAll, p);
  const cap = growthCap(s, needAll);

  // 2. Capex: expected rent growth updates toward observed growth; capacity is built for expected rent × overshoot.
  const creditOpen = c.creditSpread.values[qi] <= param(p, 'maxLendingCreditSpread');
  const loanRate = (id: string) => newLoanPct(s, id, c.riskFree.values[qi], c.creditSpread.values[qi], param(p, 'newLoanRateSpreadOverRiskFree'), p) / PCT / QUARTERS_PER_YEAR;
  const aiCapexByCloud: Record<string, number> = {};
  const chipBudgetByCloud: Record<string, number> = {};
  const buildingsCapexByCloud: Record<string, number> = {};
  const newLoans: NewLoan[] = [];
  for (const cloud of CLOUDS) {
    const rent = rentByCloud[cloud];
    const lastKey = `rent:${cloud}`;
    const last = s.memory[lastKey];
    // Rent that starts under a real contract was in the firm's plans when it signed, so it is not read as new growth.
    const signed = signedRent(s, cloud, quarter), planned = Math.max(0, signed - (s.memory[`signed:${cloud}`] ?? signed));
    s.memory[`signed:${cloud}`] = signed;
    if (last !== undefined && last > 0) updateExpectation(s, cloud, Math.min(cap, seenGrowth(s, cloud, Math.max(Math.min(rent, last), rent - planned), last, p)), p);
    s.memory[lastKey] = rent;
    const expectedRent = rent * (1 + (s.expectations[cloud] ?? 0));
    // Capex momentum: last quarter's AI capex (opening: last reported capex × hyperscalerAiCapexShare) extrapolated with
    // expected growth and the over-extrapolation factor — firms project recent growth forward (spec §8.3) — and never
    // below what new rent needs.
    const capexKey = `capex:${cloud}`;
    if (!operating(s, cloud)) { aiCapexByCloud[cloud] = 0; chipBudgetByCloud[cloud] = 0; buildingsCapexByCloud[cloud] = 0; continue; }
    const lastCapex = s.memory[`aicapex:${cloud}`] ?? (s.memory[capexKey] ?? 0) * param(p, 'hyperscalerAiCapexShare');
    const momentum = lastCapex * (1 + (s.expectations[cloud] ?? 0)) * overExtrapolationFor(s, cloud, p);
    const rentDriven = Math.max(0, (expectedRent - rent) * param(p, 'capexPerQuarterlyRentUsd'));
    // Games mode: a hyperscaler's capex is last quarter's times its chosen growth (players/hyperscalers.ts).
    const chosen = s.plan.capexGrowth[cloud];
    const action = s.plan.cloudAction[cloud];
    const wanted = chosen !== undefined ? lastCapex * (1 + chosen)
      : action !== undefined ? expandUpTo(contractNeed(s, c, cloud, rent, signed, lastCapex, p), lastCapex, 1 + ACTION_GROWTH[action]) // debt-funded clouds (players/debt-clouds.ts)
        : Math.max(momentum, rentDriven);

    // Cash-funded clouds spend from cash plus this quarter's rent (operating cash); debt-funded clouds from cash
    // plus new credit only (spec §8.3).
    const isDebtFunded = (DEBT_FUNDED as readonly string[]).includes(cloud);
    const cash = Math.max(0, s.ledger.sheets[cloud]?.cash ?? 0);
    const core = isDebtFunded ? otherBusinessCash(s, cloud, p) : s.memory[`corecash:${cloud}`] ?? 0;
    if (core > 0) flows.push({ quarter, from: CORE_CASH_PAYER, to: cloud, amountUsd: core, kind: 'core-business-cash', label: 'Core business cash' });
    let funds = cash + core + (isDebtFunded ? 0 : rent);
    let loan = 0;
    if (isDebtFunded && creditOpen && wanted > funds && !shutOut(s, cloud)) {
      loan = Math.min(wanted - funds, s.plan.creditCapacity[cloud] ?? rent * param(p, 'creditCapacityMultipleOfRent'));
      if (loan > 0) newLoans.push({ borrower: cloud, lender: DEFAULT_LENDER, amountUsd: loan, ratePerQuarter: loanRate(cloud) });
      funds += loan;
    }
    // A debt-funded cloud shut out by lenders keeps back what its bills need beyond this quarter's income. Its other
    // business's cash is in funds already and in that income, so it is kept back too.
    if (isDebtFunded && shutOut(s, cloud)) funds = Math.max(0, cash - (s.memory[`reserve:${cloud}`] ?? 0));
    const capex = Math.min(wanted, funds);
    s.memory[`aicapex:${cloud}`] = capex;
    s.memory[`unfunded:${cloud}`] = Math.max(0, wanted - capex); // capex the cloud wanted but could not fund (players read it)
    aiCapexByCloud[cloud] = capex;
    chipBudgetByCloud[cloud] = capex * param(p, 'chipShareOfAiCapex');
    buildingsCapexByCloud[cloud] = capex - chipBudgetByCloud[cloud];
    if (buildingsCapexByCloud[cloud] > 0) {
      flows.push({ quarter, from: cloud, to: BUILDINGS_PAYEE, amountUsd: buildingsCapexByCloud[cloud], kind: 'buildings-capex', label: 'Builds data centres' });
      s.pipeline.push({ owner: cloud, kind: 'buildings', units: 0, costUsd: buildingsCapexByCloud[cloud],
        arrives: s.grid.quarters[Math.min(s.grid.quarters.length - 1, qi + param(p, 'buildingLeadQuarters'))] });
    }
  }
  // On-site gas running cost (players/power.ts), booked as an operating cost.
  if (s.power) for (const cloud of CLOUDS) {
    if (!operating(s, cloud)) continue;
    const gasMw = s.power.sites.reduce((t, x) => (x.owner === cloud && x.connection === 'onsite' && x.energisedQuarter <= quarter ? t + x.mw : t), 0);
    const cost = gasMw * param(p, 'onsiteGasCostPerMwQuarter');
    if (cost > 0) flows.push({ quarter, from: cloud, to: BUILDINGS_PAYEE, amountUsd: cost, kind: 'operating-cost', label: 'On-site power' });
  }

  // Stranded GPUs: memory for the default tests (phase 5) and one event per cloud with its reason.
  if (s.power) for (const cloud of CLOUDS) {
    const units = cloudUnits(s, cloud, p);
    const idle = units * (1 - usable[cloud]);
    s.memory[`stranded:${cloud}`] = idle;
    if (mwFor(idle, p) < 1 || !operating(s, cloud)) continue; // under 1 MW idle is rounding, not stranding
    const on = energisedMw(s, cloud, qi);
    const need = on / Math.max(usable[cloud], 1e-12);
    const lost = undelivered[cloud] ? `; $${(undelivered[cloud] / 1e9).toFixed(1)}B of contracted rent not delivered` : '';
    events.push({ quarter, entityId: cloud, kind: 'stranded', reason: `${fmtMw(need - on)} of GPUs idle without power: `
      + `${fmtMw(on)} energised of ${fmtMw(need)} needed (${fmtMw(pipelineMw(s, cloud))} contracted or requested)${lost}` });
  }
  return { rentByCloud, aiCapexByCloud, chipBudgetByCloud, buildingsCapexByCloud, newLoans, flows, events };
}

const fmtMw = (mw: number) => (mw >= 1000 ? `${(mw / 1000).toFixed(1)} GW` : `${Math.round(mw)} MW`);

/** Rent due to a cloud this quarter under contracts announced in the real world (not leases the model signs itself). */
const signedRent = (s: EngineState, cloud: string, quarter: string): number => s.obligations.reduce((t, o) =>
  t + (o.quarter === quarter && o.kind === 'compute-rent' && o.payee === cloud && !s.deals[o.dealId]?.modelCreated ? o.amountUsd : 0), 0);

const YEAR = 4;
/**
 * AI capex a debt-funded cloud's customers call for (theory demandAnchor, as for the hyperscalers in demand-pull.ts): capacity for the
 * rent its contracts and learned growth add each quarter, plus what wears out. Infinity while demand is not measured.
 */
function contractNeed(s: EngineState, c: Conditions, cloud: string, rent: number, signed: number, last: number, p: EngineParams): number {
  if (!anchorOn(s) || !demandMeasured(s, c)) return Infinity;
  const later = s.grid.quarters[s.q + YEAR];
  const added = (later ? Math.max(0, signedRent(s, cloud, later) - signed) / YEAR : 0) + rent * Math.max(0, s.expectations[cloud] ?? 0);
  const need = param(p, 'capexPerQuarterlyRentUsd') * (added + rent / param(p, 'gpuEconomicLifeQuarters'));
  // As for the hyperscalers, the first measured quarter's spending is taken as justified by demand then; later ones compare to it.
  const base = s.memory[`need0:${cloud}`];
  if (base === undefined) { s.memory[`need0:${cloud}`] = need; return Infinity; }
  const spent = s.memory[`needcapex0:${cloud}`] ??= last;
  return Math.max(need, base > 0 ? spent * need / base : Infinity) * tenantFactor(s, cloud, p);
}
/** A firm may keep spending above its need, but it only expands as far as the need. */
const expandUpTo = (need: number, last: number, step: number): number => (step > 1 ? Math.max(last, Math.min(last * step, need)) : last * step);

/** Growth a firm learns from one quarter. Games mode: while rent is still below its earlier peak the growth is a rebound,
 *  and it is capped so a bounce from almost nothing is not read as a trend. Growth onto new ground counts in full. */
function seenGrowth(s: EngineState, cloud: string, rent: number, last: number, p: EngineParams): number {
  const key = `rentpeak:${cloud}`, peak = Math.max(s.memory[key] ?? 0, last), g = rent / last - 1;
  s.memory[key] = Math.max(peak, rent);
  return s.theories && rent < peak ? Math.min(g, param(p, 'maxReboundLearned')) : g;
}

/**
 * Updates a buyer's expected quarterly demand growth with this quarter's observed growth. Games mode with
 * kalmanLearning: a local-level Kalman filter (belief variance in memory `exp:<id>:v`), so a slowdown is recognised
 * gradually. Otherwise (and in rules mode): the phase 2 partial adjustment by expectationGain.
 */
export function updateExpectation(s: EngineState, id: string, observed: number, p: EngineParams): void {
  if (s.theories && theoryOn(s.theories, 'kalmanLearning')) {
    const b = kalmanStep({ mean: s.expectations[id] ?? 0, variance: s.memory[`exp:${id}:v`] ?? param(p, 'kalmanR') },
      observed, param(p, 'kalmanQ'), param(p, 'kalmanR'));
    s.expectations[id] = b.mean;
    s.memory[`exp:${id}:v`] = b.variance;
    return;
  }
  s.expectations[id] += param(p, 'expectationGain') * (observed - s.expectations[id]);
}

/**
 * How far a buyer extends recent growth into its plans (Greenwood & Shleifer 2014): the calibrated overExtrapolation,
 * or 1 (none) in games mode with extrapolativeExpectations off. (A guidance-based measure was dropped after the final
 * review: no backtest origin could see the guidance, and guidance ÷ year-to-date pace measures Q4 seasonality.)
 */
export function overExtrapolationFor(s: EngineState, id: string, p: EngineParams): number {
  if (!s.theories) return param(p, 'overExtrapolation');
  if (!theoryOn(s.theories, 'extrapolativeExpectations')) return 1;
  return param(p, 'overExtrapolation');
}

// Finance layer (spec §8.1 and the simple version of §8.5): posts the quarter's flows, books new loans, pays
// scheduled obligations and interest on unscheduled debt, borrows to cover shortfalls while credit is open, defaults
// firms that cannot pay (unpaid amounts are written down, never created as cash), depreciates chips and labels each
// firm hedge / speculative / Ponzi. Mutates s.ledger, s.defaulted and s.memory.
import { creditGrade, ladderOn, loanRatePct, openingLoanPct, shutOut } from '../credit-rating';
import type { EngineState } from '../init';
import { rescheduleCommitment } from '../contracts';
import { checkInvariant, drawLoan, netFinancialAssets, post, repayLoan } from '../ledger';
import { closeLab, labCanBorrow, seizeFleet, usedPriceFactor } from '../bust';
import { theoryOn } from '../decisions';
import { notePanic } from '../panic';
import { equityDrop } from '../estimates';
import { param } from '../params';
import type { EngineEvent, EngineParams, EntityQuarter, Flow, FlowKind, Minsky } from '../types';
import type { NewLoan } from './clouds';
import { CLOUDS } from './clouds';

export interface FinanceOut {
  entityQuarters: Record<string, EntityQuarter>;
  events: EngineEvent[];
  flows: Flow[];
  invariantErrors: string[];
}

export interface FinanceContext {
  newLoans?: readonly NewLoan[];
  /** This quarter's credit spread (percentage points); undefined means credit is open. */
  creditSpread?: number;
  /** This quarter's risk-free rate (percent); prices emergency loans. */
  riskFree?: number;
  /** This quarter's used-to-new GPU price ratio; prices distressed GPU sales. */
  gpuResale?: number;
}

/** Applies (and consumes) the labs' commitment outcomes in the plan to the schedule from this quarter on. */
export function applyCommitments(s: EngineState, p: EngineParams): void {
  const quarter = s.grid.quarters[s.q];
  for (const [key, outcome] of Object.entries(s.plan.commitment)) {
    const share = s.plan.commitmentShare[key] ?? 1;
    s.obligations = rescheduleCommitment(s.obligations, key, quarter, outcome, share, param(p, 'delayPenaltyRate'), s.grid);
    if (outcome !== 'pay') s.commitmentLog.push({ key, quarter, outcome, share });
    delete s.plan.commitment[key];
    delete s.plan.commitmentShare[key];
  }
}

/** Equity rounds the VCs decided to fund this quarter (plan.equityRaised), paid venture-capital → lab; consumed. */
function fundRounds(s: EngineState, quarter: string): Flow[] {
  const out: Flow[] = [];
  for (const [lab, usd] of Object.entries(s.plan.equityRaised)) {
    if (usd > 0 && !s.defaulted[lab] && s.ledger.sheets[lab] && s.ledger.sheets[VC]) {
      const f: Flow = { quarter, from: VC, to: lab, amountUsd: usd, kind: 'equity', label: 'Funding round' };
      post(s.ledger, f); out.push(f);
    }
    delete s.plan.equityRaised[lab];
  }
  return out;
}

/** NVIDIA's honoured guarantee calls and customer investments this quarter (plan.nvidia), consumed when paid. */
function nvidiaPayments(s: EngineState, quarter: string): Flow[] {
  const out: Flow[] = [];
  const nv = s.plan.nvidia;
  if (s.defaulted[NVIDIA_ID] || !s.ledger.sheets[NVIDIA_ID]) { nv.guaranteePayments = []; nv.investments = []; return out; }
  for (const g of nv.guaranteePayments) {
    if (nv.guarantees[g.dealId] !== 'honour' || g.usd <= 0 || !s.ledger.sheets[g.payee]) continue;
    const f: Flow = { quarter, from: NVIDIA_ID, to: g.payee, amountUsd: g.usd, kind: 'guarantee-payment', dealId: g.dealId, label: 'Honours guarantee' };
    post(s.ledger, f); out.push(f);
  }
  for (const inv of nv.investments) {
    if (inv.usd <= 0 || s.defaulted[inv.customer] || !s.ledger.sheets[inv.customer]) continue;
    const f: Flow = { quarter, from: NVIDIA_ID, to: inv.customer, amountUsd: inv.usd, kind: 'equity', label: 'NVIDIA invests' };
    post(s.ledger, f); out.push(f);
  }
  nv.guaranteePayments = []; nv.investments = [];
  return out;
}

/** Book value of an owner's GPUs: each vintage's cost less straight-line depreciation over the accounting life. */
export function chipBookValue(s: EngineState, id: string, p: EngineParams): number {
  const life = param(p, 'gpuAccountingLifeQuarters');
  return (s.ledger.sheets[id]?.chipVintages ?? []).reduce((t, v) => {
    const age = s.q - s.grid.quarters.indexOf(v.quarter);
    return t + v.costUsd * Math.max(0, Math.min(1, 1 - age / life));
  }, 0);
}

/**
 * A distressed owner sells enough GPUs, at `resale` × book value, to raise `needed` (or all it has). The buyer
 * (private credit) pays cash and takes the same share of every vintage, so net financial assets are unchanged.
 */
export function sellGpus(s: EngineState, seller: string, needed: number, resale: number, p: EngineParams): { proceeds: number; flow: Flow } {
  const quarter = s.grid.quarters[s.q];
  const worth = Math.max(0, resale) * chipBookValue(s, seller, p);
  const share = worth > 0 ? Math.min(1, needed / worth) : 0;
  const proceeds = share * worth;
  const flow: Flow = { quarter, from: EMERGENCY_LENDER, to: seller, amountUsd: proceeds, kind: 'gpu-sale', label: 'Buys used GPUs' };
  if (proceeds <= 0) return { proceeds: 0, flow };
  post(s.ledger, flow);
  const from = s.ledger.sheets[seller], to = s.ledger.sheets[EMERGENCY_LENDER];
  for (const v of from.chipVintages) {
    to.chipVintages.push({ quarter: v.quarter, units: v.units * share, costUsd: v.costUsd * share });
    v.units *= 1 - share; v.costUsd *= 1 - share;
  }
  from.chipVintages = from.chipVintages.filter(v => v.costUsd > 0);
  return { proceeds, flow };
}

const NEVER_DEFAULT = new Set(['aggregate', 'lender', 'government']);
const REVENUE_KINDS = new Set<FlowKind>(['customer-spend', 'compute-rent', 'chip-purchase', 'foundry', 'memory-purchase', 'lithography']);
const PURCHASED_COST_KINDS = new Set<FlowKind>(['compute-rent', 'foundry', 'memory-purchase', 'lithography']);
const CAPEX_KINDS = new Set<FlowKind>(['chip-purchase', 'buildings-capex']);
const CHIP_MAKERS = new Set(['nvidia', 'amd', 'broadcom', 'marvell', 'intel']);
const SUPPLIERS = new Set(['tsmc', 'sk-hynix', 'samsung', 'micron', 'asml']);
const LABS = new Set(['openai', 'anthropic', 'gemini', 'spacex', 'ai-startups', 'cerebras', 'mistral']);
const COST_SINK = 'rest-of-economy';
const EMERGENCY_LENDER = 'private-credit-other';
const VC = 'venture-capital';
const EQUITY_MARKET = 'equity-market';

/** Market value after an equity raise (cloud equity-raise design 2026-12-20): the old value falls by the drop, the cash
 *  raised is added; never below zero. */
export function afterRaise(value: number, drop: number, amount: number): number {
  return Math.max(0, value * (1 + drop) + amount);
}
const NVIDIA_ID = 'nvidia';
const PCT = 100;
const QUARTERS_PER_YEAR = 4;
const fmt = (usd: number) => `$${(usd / 1e9).toFixed(1)}B`;

export function stepFinance(s: EngineState, flows: Flow[], p: EngineParams, ctx: FinanceContext = {}): FinanceOut {
  const quarter = s.grid.quarters[s.q];
  const l = s.ledger;
  applyCommitments(s, p);
  const before = netFinancialAssets(l);
  const events: EngineEvent[] = [];
  const out: Flow[] = [];
  const canDefault = (id: string) => !NEVER_DEFAULT.has(s.kinds[id] ?? 'aggregate');
  const creditOpen = (ctx.creditSpread ?? 0) <= param(p, 'maxLendingCreditSpread');
  const emergencyRate = ((ctx.riskFree ?? 0) + (ctx.creditSpread ?? 0) + param(p, 'newLoanRateSpreadOverRiskFree')) / PCT / QUARTERS_PER_YEAR;

  // Clouds borrow at their grade (rating ladder). Reported debt with no stated rate is mostly fixed-rate bonds, so it stays
  // at the grade the firm opened with; everyone else pays the flat emergency rate.
  const graded = ladderOn(s) ? CLOUDS : [];
  const rf = ctx.riskFree ?? 0, baa = ctx.creditSpread ?? 0;
  const borrowRate: Record<string, number> = {}, openRate: Record<string, number> = {};
  for (const id of graded) {
    const g = creditGrade(s, id, p);
    borrowRate[id] = loanRatePct(g.grade, rf, baa, p) / PCT / QUARTERS_PER_YEAR;
    openRate[id] = openingLoanPct(s, id, rf, baa, p) / PCT / QUARTERS_PER_YEAR;
  }

  const per: Record<string, { revenue: number; core: number; purchased: number; capex: number; interest: number; principal: number; equity: number }> = {};
  const acc = (id: string) => (per[id] ??= { revenue: 0, core: 0, purchased: 0, capex: 0, interest: 0, principal: 0, equity: 0 });
  const record = (f: Flow) => {
    out.push(f);
    if (REVENUE_KINDS.has(f.kind)) acc(f.to).revenue += f.amountUsd;
    if (PURCHASED_COST_KINDS.has(f.kind)) acc(f.from).purchased += f.amountUsd;
    if (CAPEX_KINDS.has(f.kind) || (f.kind === 'gpu-sale' && f.from !== EMERGENCY_LENDER)) acc(f.from).capex += f.amountUsd;
    if (f.kind === 'interest') acc(f.from).interest += f.amountUsd;
    if (f.kind === 'principal') acc(f.from).principal += f.amountUsd;
    if (f.kind === 'equity') acc(f.to).equity += f.amountUsd;
    if (f.kind === 'core-business-cash') acc(f.to).core += f.amountUsd;
  };

  // 1. The layers' flows (already funded by their rules), VC rounds and new loans.
  for (const f of fundRounds(s, quarter)) record(f);
  for (const f of nvidiaPayments(s, quarter)) record(f);
  for (const f of flows) { if (!s.defaulted[f.from]) { post(l, f); record(f); } }
  for (const nl of ctx.newLoans ?? []) {
    if (s.defaulted[nl.borrower]) continue;
    const f: Flow = { quarter, from: nl.lender, to: nl.borrower, amountUsd: nl.amountUsd, kind: 'loan-draw', label: 'Borrows' };
    drawLoan(l, f, { id: `new:${nl.borrower}:${quarter}`, ratePerQuarter: nl.ratePerQuarter, maturity: s.grid.quarters[s.grid.quarters.length - 1], recourse: 'recourse' });
    record(f);
  }

  // 2. Operating costs leave the AI economy to the rest of the economy.
  for (const [id, a] of Object.entries(per)) {
    if (a.revenue <= 0 || s.defaulted[id]) continue;
    let cost = 0;
    if (CHIP_MAKERS.has(id)) cost = Math.max(0, a.revenue * (1 - (id === 'nvidia' ? s.plan.nvidia.margin ?? param(p, 'nvidiaGrossMargin') : param(p, 'nvidiaGrossMargin'))) - a.purchased);
    else if (SUPPLIERS.has(id)) cost = a.revenue * param(p, 'supplierOperatingCostRatio');
    else if (LABS.has(id)) cost = a.revenue * param(p, 'labOperatingCostRatio');
    else if (CLOUDS.includes(id)) cost = a.revenue * param(p, 'cloudOperatingCostRatio');
    if (cost > 0) {
      const f: Flow = { quarter, from: id, to: COST_SINK, amountUsd: cost, kind: 'operating-cost', label: 'Operating costs' };
      post(l, f); out.push(f);
      (per[id] as typeof per[string] & { opex?: number }).opex = cost;
    }
  }

  // 3. What each firm owes this quarter: scheduled obligations plus interest on debt without scheduled interest.
  const due: { payer: string; flow: Flow; debtId?: string; terms?: { ratePerQuarter: number; maturity: string; recourse: 'recourse' | 'non-recourse' | 'unknown' } }[] = [];
  const scheduledInterest = new Set(s.obligations.filter(o => o.kind === 'interest' && o.debtId).map(o => o.debtId!));
  for (const o of s.obligations) {
    if (o.quarter !== quarter) continue;
    const flow: Flow = { quarter, from: o.payer, to: o.payee, amountUsd: o.amountUsd, kind: o.kind, dealId: o.dealId, label: o.label };
    due.push({ payer: o.payer, flow, debtId: o.debtId,
      terms: o.kind === 'loan-draw' ? { ratePerQuarter: o.ratePerQuarter ?? emergencyRate, maturity: o.maturity ?? quarter, recourse: o.recourse ?? 'unknown' } : undefined });
  }
  for (const [id, sheet] of Object.entries(l.sheets)) {
    for (const d of sheet.debt) {
      if (scheduledInterest.has(d.id)) continue;
      // An unstated (floating) rate is priced at risk-free + credit spread + the new-loan premium.
      const rate: number = Number.isFinite(d.ratePerQuarter) ? (d.ratePerQuarter as number) : openRate[id] ?? emergencyRate;
      if (rate <= 0 || d.principal <= 0) continue;
      due.push({ payer: id, flow: { quarter, from: id, to: d.lenderId, amountUsd: d.principal * rate, kind: 'interest', label: 'Interest' } });
    }
  }
  const owed: Record<string, { interest: number; principal: number }> = {};
  for (const x of due) {
    const o = (owed[x.payer] ??= { interest: 0, principal: 0 });
    if (x.flow.kind === 'interest') o.interest += x.flow.amountUsd;
    if (x.flow.kind === 'principal') o.principal += x.flow.amountUsd;
  }

  // 4. Pay. Each firm's total due (excluding loan draws) is compared with its cash once: a shortfall is covered by ONE
  //    rescue loan for the quarter while credit is open (contracted money coming in the same quarter counts), otherwise the firm defaults and its unpaid obligations are
  //    written down (nothing is posted). One loan per firm per quarter keeps the number of debt instruments linear.
  for (const x of due) if (x.flow.kind === 'loan-draw' && !s.defaulted[x.payer] && x.flow.amountUsd > 0) {
    drawLoan(l, x.flow, { id: x.debtId ?? `deal:${x.flow.dealId}:${x.flow.to}`, ...x.terms! });
    record(x.flow);
  }
  const losses: Record<string, number> = s.plan.nvidia.writeOff && !s.defaulted.nvidia ? { nvidia: s.plan.nvidia.writeOff } : {};
  const failed = s.scenario?.labFailure;
  const totalDue: Record<string, number> = {};
  for (const x of due) if (x.flow.kind !== 'loan-draw' && x.flow.amountUsd > 0) totalDue[x.payer] = (totalDue[x.payer] ?? 0) + x.flow.amountUsd;
  // Contracted money due to a firm this quarter counts toward its own bills, but only from a payer that can clearly pay:
  // one outside the default rules, or one whose cash covers everything it owes. Settled once, before anyone borrows, so
  // the order firms are handled in does not matter.
  const solvent = new Set(Object.keys(totalDue).filter(id => !canDefault(id) || l.sheets[id].cash >= totalDue[id]));
  const paysInFull = (id: string) => solvent.has(id) && !s.defaulted[id];
  const incoming = (id: string) => due.reduce((t, x) =>
    t + (x.flow.to === id && x.flow.kind !== 'loan-draw' && x.flow.amountUsd > 0 && paysInFull(x.payer) ? x.flow.amountUsd : 0), 0);
  const failures: Parameters<typeof notePanic>[1] = [];
  const fail = (id: string) => {
    const lost = { debt: s.ledger.sheets[id]?.debt.reduce((t, d) => t + d.principal, 0) ?? 0,
      recovered: (ctx.gpuResale ?? 0) * usedPriceFactor(s) * chipBookValue(s, id, p), stakes: 0 };
    failures.push(lost);
    s.defaulted[id] = true;
    if (CLOUDS.includes(id)) seizeFleet(s, id);
    if (!LABS.has(id)) return;
    const c = closeLab(s, id, per[id]?.revenue ?? 0, p);
    lost.stakes = Object.values(c.losses).reduce((t, x) => t + x, 0);
    for (const [b, usd] of Object.entries(c.losses)) losses[b] = (losses[b] ?? 0) + usd;
    return c.events;
  };
  if (failed && failed.quarter === quarter && !s.defaulted[failed.lab])
    events.push({ quarter, entityId: failed.lab, kind: 'default', reason: 'Fails in this what-if run' }, ...(fail(failed.lab) ?? []));
  for (const [payerId, amount] of Object.entries(totalDue)) {
    if (s.defaulted[payerId] || !canDefault(payerId)) continue;
    let short = amount - l.sheets[payerId].cash;
    if (short > 0) short -= incoming(payerId);
    if (short <= 0) continue;
    // Games mode: the firm's chosen way to cover a shortfall (players/debt-clouds.ts); absent = the phase 2 rule.
    const action = s.plan.shortfall[payerId];
    if (action === 'issue-stock') {
      // Reported float, else book equity, else the value the firm priced the raise at (firms with neither reported).
      const key = s.memory[`equity:${payerId}`] !== undefined && s.memory[`float:${payerId}`] === undefined ? `equity:${payerId}` : `float:${payerId}`;
      const value = s.memory[key] ?? s.plan.issueValue[payerId] ?? NaN;
      if (Number.isFinite(value) && value > short) {
        const est = s.restraint?.equity;
        const drop = s.theories && theoryOn(s.theories, 'peckingOrder') ? equityDrop(est, short / value) : 0;
        const f: Flow = { quarter, from: EQUITY_MARKET, to: payerId, amountUsd: short, kind: 'equity', label: 'Issues stock' };
        post(l, f);
        record(f);
        s.memory[key] = afterRaise(value, drop, short);
        const basis = est && !est.method.startsWith('assumption') ? `measured on ${est.events} raises` : 'assumed';
        events.push({ quarter, entityId: payerId, kind: 'equity-raise',
          reason: `Issued ${fmt(short)} of stock to meet payments due; shares fell ${(-drop * 100).toFixed(1)}% (${basis})` });
        continue;
      }
    }
    if (action === 'sell-gpus') {
      const sale = sellGpus(s, payerId, short, (ctx.gpuResale ?? 0) * usedPriceFactor(s), p);
      if (sale.proceeds > 0) {
        record(sale.flow);
        events.push({ quarter, entityId: payerId, kind: 'asset-sale', reason: `Sold GPUs for ${fmt(sale.proceeds)} to meet payments due` });
      }
      short -= sale.proceeds;
      if (short <= 1) continue;
    }
    const labStopped = LABS.has(payerId) && !labCanBorrow(s, payerId, short, per[payerId]?.revenue ?? 0, p);
    if (creditOpen && !labStopped && !shutOut(s, payerId) && action !== 'default' && action !== 'sell-gpus') {
      const f: Flow = { quarter, from: EMERGENCY_LENDER, to: payerId, amountUsd: short, kind: 'loan-draw', label: 'Borrows' };
      drawLoan(l, f, { id: `rescue:${payerId}:${quarter}`, ratePerQuarter: borrowRate[payerId] ?? emergencyRate, maturity: s.grid.quarters[s.grid.quarters.length - 1], recourse: 'recourse' });
      record(f);
      events.push({ quarter, entityId: payerId, kind: 'loan-draw', reason: `Borrowed ${fmt(short)} to meet payments due` });
    } else {
      const after = fail(payerId) ?? [];
      const o = owed[payerId] ?? { interest: 0, principal: 0 };
      events.push({ quarter, entityId: payerId, kind: 'default',
        reason: labStopped
          ? `Was ${fmt(short)} short of the payments due and lenders would not cover it: its debt would be too high for its revenue`
          : creditOpen && shutOut(s, payerId)
          ? `Could not cover ${fmt(o.interest + o.principal)} of debt service due; lenders had stopped lending to it because its debt is too high for its cash flow`
          : creditOpen
          ? `Chose to default with ${fmt(o.interest + o.principal)} of debt service due rather than ${action === 'sell-gpus' ? 'sell more GPUs' : 'borrow'}; credit was open at ${(ctx.creditSpread ?? 0).toFixed(1)} points of spread`
          : `Cash ran out with ${fmt(o.interest + o.principal)} of debt service due; credit at ${(ctx.creditSpread ?? 0).toFixed(1)} points of spread was unavailable` }, ...after);
    }
  }
  for (const x of due) {
    const { flow } = x;
    if (flow.kind === 'loan-draw' || s.defaulted[x.payer] || flow.amountUsd <= 0) continue;
    if (flow.kind === 'principal') repayLoan(l, flow, x.debtId!); else post(l, flow);
    record(flow);
  }

  notePanic(s, failures, p);

  // 5. Per-entity quarter results.
  const entityQuarters: Record<string, EntityQuarter> = {};
  for (const [id, sheet] of Object.entries(l.sheets)) {
    if (!s.active[id]) continue;
    const a = acc(id) as typeof per[string] & { opex?: number };
    const opex = a.opex ?? 0;
    const depreciation = sheet.chipVintages.reduce((t, v) => {
      const age = s.q - s.grid.quarters.indexOf(v.quarter);
      return t + (v.quarter <= quarter && age < param(p, 'gpuAccountingLifeQuarters') ? v.costUsd / param(p, 'gpuAccountingLifeQuarters') : 0);
    }, 0);
    const ocf = a.revenue + a.core - opex - a.purchased;
    const netIncome = ocf - a.interest - depreciation - (losses[id] ?? 0);
    sheet.retainedEarnings += netIncome;
    s.memory[`ocf:${id}`] = ocf; // read by players next quarter
    if (s.memory[`rev:${id}`] !== undefined) s.memory[`rev-1:${id}`] = s.memory[`rev:${id}`];
    s.memory[`rev:${id}`] = a.revenue;
    sheet.equityRaised += a.equity;
    const o = owed[id] ?? { interest: 0, principal: 0 };
    const minsky: Minsky = ocf >= o.interest + o.principal ? 'hedge' : ocf >= o.interest ? 'speculative' : 'ponzi';
    const prevKey = `minsky:${id}`;
    if (canDefault(id) && s.memory[prevKey] !== undefined && s.memory[prevKey] !== MINSKY_CODE[minsky])
      events.push({ quarter, entityId: id, kind: 'minsky-change', reason: `Now ${minsky}: operating cash ${fmt(ocf)} vs interest ${fmt(o.interest)} and principal ${fmt(o.principal)} due` });
    s.memory[prevKey] = MINSKY_CODE[minsky];
    entityQuarters[id] = {
      quarter, revenue: a.revenue, operatingCost: opex + a.purchased, capex: a.capex, operatingCashFlow: ocf, netIncome,
      cash: sheet.cash, debt: sheet.debt.reduce((t, d) => t + d.principal, 0), equityRaised: sheet.equityRaised,
      minsky, defaulted: !!s.defaulted[id], modelled: true,
    };
  }

  const err = checkInvariant(l, before);
  return { entityQuarters, events, flows: out, invariantErrors: err ? [`${quarter}: ${err}`] : [] };
}

const MINSKY_CODE: Record<Minsky, number> = { hedge: 0, speculative: 1, ponzi: 2 };

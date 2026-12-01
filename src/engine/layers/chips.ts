// Chips layer (spec §8.2–8.3): GPU retirement and replacement, bullwhip ordering, weakest-link supply cap
// (CoWoS, HBM, power), chip-maker revenue and supplier payments. Units are accelerator-equivalents priced at the
// NVIDIA average selling price. Mutates s.market (installed base, backlog), s.pipeline and s.memory.
import { aspAt, capacityFactorAt, SUPPLY_ANCHOR } from '../supply-path';
import type { EngineState } from '../init';
import { theoryOn } from '../decisions';
import { param } from '../params';
import type { Conditions, EngineEvent, EngineParams, Flow, NvidiaQuarter } from '../types';
import { CASH_FUNDED, type CloudsOut } from './clouds';

export type Binding = 'none' | 'cowos' | 'hbm' | 'power';

export interface ChipsOut {
  ordersUnits: number;
  shippedUnits: number;
  replacementUnits: number;
  shortfallUnits: number; // this quarter's paid demand that supply could not ship (backlog holds it, plus unpaid orders)
  bindingConstraint: Binding;
  revenueByMaker: Record<string, number>;
  supplierRevenue: Record<'tsmc' | 'sk-hynix' | 'asml', number>;
  nvidia: Omit<NvidiaQuarter, 'quarter' | 'netIncome' | 'eps'>;
  events: EngineEvent[];
  flows: Flow[];
}

/** Own-design chip programmes: the cloud that funds them and the partner paid for them. */
const CUSTOM: Record<string, string> = { alphabet: 'broadcom', amazon: 'marvell' };
const WEEKS_PER_QUARTER = 13;
const KW_PER_GW = 1e6;

/** Shipment ceiling this quarter and which input binds it. Power caps the installed base, so its limit is headroom. */
/**
 * CoWoS (TSMC) or HBM (SK Hynix) ceiling in accelerators per quarter. Up to the anchor quarter (end-2026, where the
 * estimates are sourced) and in rules mode: the published path. In games mode after the anchor: the anchor level plus
 * the additions the supplier decided that have arrived (players/suppliers.ts).
 */
export function supplierCapacity(s: EngineState, p: EngineParams, supplier: 'tsmc' | 'sk-hynix'): number {
  const q = s.grid.quarters[s.q];
  const base = param(p, supplier === 'tsmc' ? 'cowosUnitsPerQuarter' : 'hbmUnitsPerQuarter');
  const decided = Object.keys(s.plan.supplierCapacityAdds).length > 0;
  if (!decided || q <= SUPPLY_ANCHOR) return base * capacityFactorAt(p, q);
  const added = s.market.capacityAdds.filter(a => a.supplier === supplier && a.arrives <= q && a.arrives > SUPPLY_ANCHOR)
    .reduce((t, a) => t + a.units, 0);
  return base * capacityFactorAt(p, SUPPLY_ANCHOR) + added;
}

/**
 * Bottleneck theory (Adner & Kapoor 2010; Hannah & Eisenhardt 2018): the owner of the binding constraint gains pricing
 * power. Multiplier on its share of chip cost: 1 + bottleneckPremium × shortfall ÷ capacity, capped at 1 + premium.
 */
export function bottleneckShareMultiplier(available: number, cap: number, p: EngineParams): number {
  const b = param(p, 'bottleneckPremium');
  if (!(cap > 0)) return 1 + b;
  return 1 + b * Math.min(1, Math.max(0, available - cap) / cap);
}

export function supplyCapacity(s: EngineState, c: Conditions, p: EngineParams): { units: number; binding: Exclude<Binding, 'none'> } {
  // GPUs shipped but not yet installed will draw power too. Games mode counts them against the headroom so shipments do
  // not overshoot the power that exists and then stall for quarters; rules mode keeps the phase 2 reference unchanged.
  const inTransit = s.theories ? s.pipeline.filter(x => x.kind === 'gpus').reduce((a, x) => a + x.units, 0) : 0;
  const installed = s.market.installedGpus.reduce((a, v) => a + v.units, 0) + inTransit;
  const powerUnits = (c.powerGw.values[s.q] * KW_PER_GW * param(p, 'powerLoadFactor')) / param(p, 'kwPerAccelerator');
  const caps: [Exclude<Binding, 'none'>, number][] = [
    ['cowos', supplierCapacity(s, p, 'tsmc')],
    ['hbm', supplierCapacity(s, p, 'sk-hynix')],
    ['power', Math.max(0, powerUnits - installed)],
  ];
  const [binding, units] = caps.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { units, binding };
}

export function stepChips(s: EngineState, cl: CloudsOut, c: Conditions, p: EngineParams): ChipsOut {
  const qi = s.q;
  const quarter = s.grid.quarters[qi];
  const asp = aspAt(p, quarter) * s.plan.nvidia.priceIndex; // games mode: NVIDIA's pricing decision (1 in rules mode)
  const flows: Flow[] = [];
  const events: EngineEvent[] = [];

  // 1. Arrivals and retirements.
  for (const item of s.pipeline.filter(x => x.kind === 'gpus' && x.arrives === quarter))
    s.market.installedGpus.push({ quarter, units: item.units, costUsd: item.costUsd });
  s.pipeline = s.pipeline.filter(x => x.arrives !== quarter);
  const life = param(p, 'gpuEconomicLifeQuarters');
  const retireBefore = s.grid.quarters[Math.max(0, qi - life)];
  const retired = s.market.installedGpus.filter(v => v.quarter < retireBefore).reduce((a, v) => a + v.units, 0);
  s.market.installedGpus = s.market.installedGpus.filter(v => v.quarter >= retireBefore);

  // 2. What each cloud wants to buy, by maker.
  const wantUsd: Record<string, Record<string, number>> = {}; // maker -> cloud -> USD
  const addWant = (maker: string, cloud: string, usd: number) => { (wantUsd[maker] ??= {})[cloud] = (wantUsd[maker][cloud] ?? 0) + usd; };
  const nvShare = param(p, 'nvidiaShareOfAccelerators') * (s.plan.nvidia.trust ?? 1);
  for (const [cloud, budget] of Object.entries(cl.chipBudgetByCloud)) {
    if (budget <= 0 || s.defaulted[cloud]) continue;
    // Games mode: the hyperscaler's own-chip share decision (plan.customShare); rules mode: the fixed share.
    const custom = CUSTOM[cloud] ? budget * (s.plan.customShare[cloud] ?? param(p, 'customChipShareOfBudget')) : 0;
    if (custom > 0) addWant(CUSTOM[cloud], cloud, custom);
    addWant('nvidia', cloud, (budget - custom) * nvShare);
    addWant('amd', cloud, (budget - custom) * (1 - nvShare));
  }
  const demandUnits = Object.values(wantUsd).reduce((a, m) => a + Object.values(m).reduce((x, y) => x + y, 0), 0) / asp;

  // 3. Bullwhip ordering against a target backlog of expected shipments.
  const expKey = 'chips:expectedShipments';
  const expected = s.memory[expKey] ?? demandUnits;
  const target = (param(p, 'bullwhipInventoryWeeks') / WEEKS_PER_QUARTER) * expected;
  const ordersUnits = Math.max(0, demandUnits + param(p, 'bullwhipCorrectionRate') * (target - s.market.backlogUnits));
  s.memory[expKey] = expected + param(p, 'expectationGain') * (demandUnits - expected);

  // 4. Weakest-link supply cap.
  const cap = supplyCapacity(s, c, p);
  const available = ordersUnits + s.market.backlogUnits;
  // Units ship only against this quarter's paid demand; the rest (bullwhip extra, older backlog) waits in backlog.
  const shippedUnits = Math.min(available, cap.units, demandUnits);
  const bound = available > cap.units;
  s.market.backlogUnits = available - shippedUnits;
  const fill = demandUnits > 0 ? Math.min(1, shippedUnits / demandUnits) : 0;
  s.memory['chips:fill'] = demandUnits > 0 ? fill : 1; // read by players next quarter
  s.memory['chips:bound'] = bound ? 1 : 0;
  if (s.memory['chips:demandUnits'] !== undefined) s.memory['chips:demandUnits-1'] = s.memory['chips:demandUnits'];
  s.memory['chips:demandUnits'] = demandUnits; // order history for the suppliers' learning filter
  for (const [cloud, usd] of Object.entries(wantUsd.nvidia ?? {})) s.memory[`chips:want:${cloud}`] = usd;
  // Games mode, supply-bound: NVIDIA's allocation decides who gets the scarce chips (players/nvidia.ts).
  const allocating = bound && Object.keys(s.plan.nvidia.allocation).length > 0;
  const nvFill = allocating ? allocationFill(fill, wantUsd.nvidia ?? {}, s.plan.nvidia.allocation) : {};
  const paidByCloud: Record<string, number> = {};
  if (bound) events.push({ quarter, entityId: 'nvidia', kind: 'supply-bound',
    reason: `${cap.binding === 'hbm' ? 'HBM memory' : cap.binding === 'cowos' ? 'CoWoS packaging' : 'Data-centre power'} limits shipments to ${Math.round(cap.units).toLocaleString('en-US')} units` });

  // 5. Revenue and payments, in proportion to what shipped.
  const revenueByMaker: Record<string, number> = {};
  let hyperscale = 0;
  let aiCloudsEnterprise = 0;
  let linked = 0;
  for (const [maker, byCloud] of Object.entries(wantUsd)) {
    const label = maker in CUSTOM_PARTNER_LABEL ? CUSTOM_PARTNER_LABEL[maker] : 'Buys GPUs';
    for (const [cloud, usd] of Object.entries(byCloud)) {
      const paid = usd * (maker === 'nvidia' && allocating ? nvFill[cloud] ?? fill : fill);
      paidByCloud[cloud] = (paidByCloud[cloud] ?? 0) + paid;
      if (paid <= 0) continue;
      revenueByMaker[maker] = (revenueByMaker[maker] ?? 0) + paid;
      flows.push({ quarter, from: cloud, to: maker, amountUsd: paid, kind: 'chip-purchase', label });
      if (maker === 'nvidia') {
        if ((CASH_FUNDED as readonly string[]).includes(cloud)) hyperscale += paid; else aiCloudsEnterprise += paid;
        if (s.nvidiaLinked.includes(cloud)) linked += paid;
      }
    }
  }
  const chipRevenue = Object.values(revenueByMaker).reduce((a, b) => a + b, 0);
  // Games mode with the bottleneck theory: the binding supplier's share rises with the shortfall. With power binding
  // there is no price premium here: energised clouds already take the rent stranded ones lose (layers/clouds.ts).
  const premium = (who: 'cowos' | 'hbm') => (s.theories && theoryOn(s.theories, 'bottleneck') && bound && cap.binding === who
    ? bottleneckShareMultiplier(available, cap.units, p) : 1);
  const supplierRevenue = {
    tsmc: chipRevenue * param(p, 'tsmcShareOfChipCost') * premium('cowos'),
    'sk-hynix': chipRevenue * param(p, 'skHynixShareOfChipCost') * premium('hbm'),
    asml: 0,
  };
  supplierRevenue.asml = supplierRevenue.tsmc * param(p, 'asmlShareOfTsmcCapex');
  for (const [maker, rev] of Object.entries(revenueByMaker)) {
    const share = rev / chipRevenue;
    flows.push({ quarter, from: maker, to: 'tsmc', amountUsd: supplierRevenue.tsmc * share, kind: 'foundry', label: 'Manufacturing' });
    flows.push({ quarter, from: maker, to: 'sk-hynix', amountUsd: supplierRevenue['sk-hynix'] * share, kind: 'memory-purchase', label: 'Buys memory' });
  }
  if (supplierRevenue.asml > 0) flows.push({ quarter, from: 'tsmc', to: 'asml', amountUsd: supplierRevenue.asml, kind: 'lithography', label: 'Lithography' });

  // 6. Shipped units arrive after the GPU lead time; chip vintages land on the buyers' balance sheets.
  if (shippedUnits > 0) {
    const arrives = s.grid.quarters[Math.min(s.grid.quarters.length - 1, qi + param(p, 'gpuLeadQuarters'))];
    s.pipeline.push({ owner: 'clouds', kind: 'gpus', units: shippedUnits, costUsd: shippedUnits * asp, arrives });
    for (const [cloud, budget] of Object.entries(cl.chipBudgetByCloud)) {
      if (budget <= 0 || !s.ledger.sheets[cloud]) continue;
      const spent = allocating ? paidByCloud[cloud] ?? 0 : budget * fill;
      s.ledger.sheets[cloud].chipVintages.push({ quarter, units: spent / asp, costUsd: spent });
    }
  }

  const edge = param(p, 'edgeNonAiQuarterlyUsd');
  if (edge > 0) flows.push({ quarter, from: 'non-ai-customers', to: 'nvidia', amountUsd: edge, kind: 'customer-spend', label: 'PCs & gaming' });
  const dataCenter = hyperscale + aiCloudsEnterprise;
  s.memory['nv:dc'] = dataCenter; // read by NVIDIA's guarantee decision next quarter
  const nvRevenue = dataCenter + edge;
  return {
    ordersUnits, shippedUnits, replacementUnits: Math.min(retired, shippedUnits + retired),
    shortfallUnits: Math.max(0, demandUnits - shippedUnits), bindingConstraint: bound ? cap.binding : 'none',
    revenueByMaker, supplierRevenue,
    nvidia: {
      revenue: nvRevenue, dataCenter, hyperscale, aiCloudsEnterprise, edge, physicalAi: 0,
      grossMargin: s.plan.nvidia.margin ?? param(p, 'nvidiaGrossMargin'), unitsShipped: (revenueByMaker.nvidia ?? 0) / asp,
      supplyShortfallUnits: s.market.backlogUnits, customerFinancedShare: nvRevenue > 0 ? linked / nvRevenue : 0,
    },
    events, flows,
  };
}

const CUSTOM_PARTNER_LABEL: Record<string, string> = { broadcom: 'Own chips', marvell: 'Own chips' };

/**
 * Per-buyer share of NVIDIA demand filled when supply binds: the average fill is kept, but each buyer's fill is scaled
 * by its allocation weight relative to the demand-weighted average (capped at 1, so total shipped never exceeds it).
 */
export function allocationFill(fill: number, demand: Record<string, number>, weights: Record<string, number>): Record<string, number> {
  const total = Object.values(demand).reduce((a, b) => a + b, 0);
  const avg = total > 0 ? Object.entries(demand).reduce((t, [c, d]) => t + d * (weights[c] ?? 1), 0) / total : 1;
  return Object.fromEntries(Object.keys(demand).map(c => [c, avg > 0 ? Math.min(1, (fill * (weights[c] ?? 1)) / avg) : fill]));
}

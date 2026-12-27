// Suppliers (spec §8.4, owner decision 2026-11-28): TSMC (CoWoS packaging) and SK Hynix (HBM memory) choose how much
// capacity to add each quarter — 0, 5, 10 or 15% of current capacity — arriving after their lead time (time-to-build,
// Kydland & Prescott 1982). They forecast demand with a learning filter on order growth (Kalman), so a boom can lead
// them to overbuild and a slowdown is recognised gradually. Utility over the horizon after arrival: extra units sold ×
// their margin, less the build cost and a cost for idle capacity.
import { compactRecord, makeRecord, theoryOn } from '../decisions';
import { kalmanStep } from '../games';
import type { EngineState } from '../init';
import { supplierCapacity } from '../layers/chips';
import { param } from '../params';
import { aspAt } from '../supply-path';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import type { Option } from './hyperscalers';

export const ADD_OPTIONS = [0, 0.05, 0.1, 0.15] as const;
export const SUPPLIERS = ['tsmc', 'sk-hynix'] as const;
type Supplier = typeof SUPPLIERS[number];

export interface SupplierContext {
  supplier: Supplier;
  /** Capacity now, in accelerators per quarter. */
  capacity: number;
  /** Capacity already decided that will have arrived by the time a new addition would. */
  pipeline: number;
  lead: number;
  /** Last quarter's accelerator orders and backlog (units). */
  demandUnits: number;
  backlogUnits: number;
  /** Expected quarterly growth of orders (learning filter). */
  expectedGrowth: number;
  /** Supplier revenue per accelerator. */
  revenuePerUnit: number;
}

/** Updates the supplier's belief about order growth with last quarter's observation and returns its context. */
export function supplierContext(s: EngineState, _c: Conditions, p: EngineParams, supplier: Supplier, th?: Theories): SupplierContext {
  const q = s.grid.quarters[s.q];
  const lead = param(p, supplier === 'tsmc' ? 'cowosLeadQuarters' : 'hbmLeadQuarters');
  const arrival = s.grid.quarters[Math.min(s.grid.quarters.length - 1, s.q + lead)];
  const d1 = s.memory['chips:demandUnits'], d0 = s.memory['chips:demandUnits-1'];
  const mKey = `kal:${supplier}:m`, vKey = `kal:${supplier}:v`;
  let growth = s.memory[mKey] ?? param(p, 'aiSpendLongRunQuarterlyGrowth');
  if (d1 !== undefined && d0 !== undefined && d0 > 0 && th) {
    const obs = d1 / d0 - 1;
    if (theoryOn(th, 'kalmanLearning')) {
      const b = kalmanStep({ mean: growth, variance: s.memory[vKey] ?? param(p, 'kalmanR') }, obs, param(p, 'kalmanQ'), param(p, 'kalmanR'));
      growth = b.mean; s.memory[vKey] = b.variance;
    } else growth += param(p, 'expectationGain') * (obs - growth);
    s.memory[mKey] = growth;
  }
  const share = param(p, supplier === 'tsmc' ? 'tsmcShareOfChipCost' : 'skHynixShareOfChipCost');
  return {
    supplier, capacity: supplierCapacity(s, p, supplier), lead,
    pipeline: s.market.capacityAdds.filter(a => a.supplier === supplier && a.arrives > q && a.arrives <= arrival).reduce((t, a) => t + a.units, 0),
    demandUnits: d1 ?? s.market.installedGpus.reduce((t, v) => t + v.units, 0) / param(p, 'gpuEconomicLifeQuarters'),
    backlogUnits: s.market.backlogUnits, expectedGrowth: growth, revenuePerUnit: aspAt(p, q) * s.plan.nvidia.priceIndex * share,
  };
}

export function capacityOptions(x: SupplierContext, p: EngineParams): Option[] {
  const H = param(p, 'decisionHorizonQuarters');
  // The added capacity is valued over a full decision horizon after it arrives (it keeps selling once built), not only the
  // part of the horizon left after the build lead time — a lead longer than H would otherwise leave a single quarter of sales.
  const selling = H;
  const margin = 1 - param(p, 'supplierOperatingCostRatio');
  // Expected orders when the capacity arrives, plus clearing today's backlog over the horizon.
  const demand = x.demandUnits * (1 + x.expectedGrowth) ** x.lead + x.backlogUnits / H;
  const without = x.capacity + x.pipeline;
  return ADD_OPTIONS.map(f => {
    const add = f * x.capacity;
    const extraSold = Math.min(demand, without + add) - Math.min(demand, without);
    const value = extraSold * x.revenuePerUnit * margin * selling;
    // The build cost is spread over the capacity's life; only the share used up over those H selling quarters counts.
    const build = add * param(p, 'capacityCostPerUnit') * Math.min(1, H / param(p, 'capacityLifeQuarters'));
    const idle = param(p, 'overcapacityCost') * Math.max(0, without + add - demand) * x.revenuePerUnit * selling
      - param(p, 'overcapacityCost') * Math.max(0, without - demand) * x.revenuePerUnit * selling;
    return { label: f === 0 ? 'Add nothing' : `Add ${f * 100}%`, utility: value - build - idle, parts: { extraSales: value, buildCost: -build, idleCost: -idle } };
  });
}

const fmtK = (u: number) => `${(u / 1e3).toFixed(0)}k`;

export function decideSuppliers(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  const quarter = s.grid.quarters[s.q];
  const out: DecisionRecord[] = [];
  for (const sup of SUPPLIERS) {
    const x = supplierContext(s, c, p, sup, th);
    const rec = makeRecord({ quarter, playerId: sup, game: 'payoff-table', lambda: param(p, 'lambdaSupplier'),
      options: capacityOptions(x, p), question: `How much ${sup === 'tsmc' ? 'CoWoS packaging' : 'HBM memory'} capacity to add?`,
      reason: o => `${o.label}: orders ${fmtK(x.demandUnits)} units a quarter expected to grow ${(x.expectedGrowth * 100).toFixed(1)}% a quarter, `
        + `backlog ${fmtK(x.backlogUnits)}, capacity ${fmtK(x.capacity)} (+${fmtK(x.pipeline)} on the way); arrives in ${x.lead} quarters` });
    const units = ADD_OPTIONS[rec.chosen] * x.capacity;
    s.plan.supplierCapacityAdds[sup] = units;
    if (units > 0) s.market.capacityAdds.push({ supplier: sup, units, arrives: s.grid.quarters[Math.min(s.grid.quarters.length - 1, s.q + x.lead)] });
    out.push(compactRecord(rec, false));
  }
  return out;
}

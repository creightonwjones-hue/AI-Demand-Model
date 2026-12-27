// NVIDIA's prices and margins move with its sales (owner decision 2026-12-27). Games mode with theory `priceCycle` only.
//
// Before this, the price per chip rose at a fixed rate for ever and the gross margin never moved, whatever demand did. The rate was
// measured in 2023-2026, when every quarter set a sales record, so here it holds only while sales keep setting records:
//   - a new record last quarter: the price rises along the measured path;
//   - below the record: the price stops rising, and falls by `priceFallPerSalesFall` percent for each 1% sales are below it.
// Unit costs do not fall with the price, so the gross margin falls too: margin = 1 - (1 - normal margin) / price level.
// When sales reach a new low, chips already made for the lost orders are written off (`unsoldStockPerSalesFall`).
//
// Firms plan capacity, not dollars, so a lower price means a smaller bill for the same chips (layers/chips.ts): cheaper chips do not
// bring in extra orders. Uses last quarter's Data Center orders, so nothing here sees the future.
import { theoryOn } from './decisions';
import type { EngineState } from './init';
import { param } from './params';
import type { EngineParams } from './types';

const PEAK = 'price:peak', LOW = 'price:low', HELD = 'price:held';

export interface PriceCycle {
  /** Price for the same chip against its boom level, 0-1. */
  level: number;
  /** Price rises missed since the boom path was left, 0-1. */
  held: number;
  /** Unsold stock written off this quarter, USD. */
  writeOff: number;
}

/** Call once a quarter, before chips are sold. */
export function stepPriceCycle(s: EngineState, p: EngineParams): PriceCycle | undefined {
  // What buyers wanted, not what shipped: in a shortage sales fall because supply runs out, and that is no reason to cut prices.
  const m = s.memory, sales = m['nv:dc'] / Math.max(m['chips:fill'] ?? 1, 0.01);
  if (!s.theories || theoryOn(s.theories, 'priceCycle') !== 1 || !(sales > 0)) return undefined;
  const peak = m[PEAK];
  if (peak === undefined || sales >= peak) {
    m[PEAK] = m[LOW] = sales;
    return { level: 1, held: (m[HELD] ??= 1), writeOff: 0 };
  }
  m[HELD] = (m[HELD] ?? 1) / (1 + param(p, 'nvidiaAspQuarterlyGrowth'));
  const writeOff = param(p, 'unsoldStockPerSalesFall') * Math.max(0, m[LOW] - sales);
  m[LOW] = Math.min(m[LOW], sales);
  return { level: (sales / peak) ** param(p, 'priceFallPerSalesFall'), held: m[HELD], writeOff };
}

/** Gross margin at a price level, with the cost of a chip unchanged. */
export const marginAt = (normal: number, level: number): number => 1 - (1 - normal) / level;

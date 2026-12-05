import { describe, expect, it } from 'vitest'
import { asOfView, type BuildData } from '../../src/engine/asof'
import { loadBuild } from '../../src/engine/node-io'
import { asOfFor, fiscalYearSum } from '../../src/engine/backtest'
import { backtestPaths } from '../../src/engine/backtest-paths'
import { loadParams } from '../../src/engine/node-io'
import type { QuarterKey } from '../../src/data/schema'
import { addQuarters } from '../../src/data/quarters'

const build = loadBuild()
const actualAt = (b: BuildData, id: string, metric: 'revenue', q: QuarterKey, asOf: string) =>
  asOfView(b, asOf).fact(id, metric, q)!.value

// Benchmarks and scores are tested in python/tests/test_backtest.py (Step P); the engine's side is tested here.
describe('backtestPaths', () => {
  const paths = backtestPaths(build, loadParams(), ['2024Q1', '2024Q2'])
  it('forecasts the horizons after each origin with finite model values', () => {
    const steps = paths.flatMap(o => Object.values(o.targets).flatMap(t => t!.steps.map(st => ({ ...st, origin: o.origin }))))
    expect(steps.length).toBeGreaterThan(0)
    expect(steps.every(st => st.quarter > st.origin && st.horizon >= 1 && st.horizon <= 8 && Number.isFinite(st.model))).toBe(true)
  })
  it('builds the history only from data known at the origin', () => {
    const o = paths[0]
    const view = asOfView(build, asOfFor(o.origin))
    // the last NVIDIA quarter public by asOf (NVIDIA files ~60 days after quarter end, so possibly the one before)
    const lastKnown = [o.origin, addQuarters(o.origin, -1)].find(q => view.fact('nvidia', 'revenue', q))!
    expect(o.targets.nvidiaRevenue!.hist.at(-1)).toBeCloseTo(actualAt(build, 'nvidia', 'revenue', lastKnown, asOfFor(o.origin)), -3)
    expect(view.fact('nvidia', 'revenue', addQuarters(o.origin, 1))).toBeUndefined()
  })
})

describe('benchmarks and fiscal years', () => {
  it('asOf is 45 days after the origin quarter ends', () => {
    expect(asOfFor('2024Q1')).toBe('2024-05-15')
    expect(asOfFor('2024Q4')).toBe('2025-02-14')
  })

  it('sums the four calendar quarters inside an NVIDIA fiscal year (Feb–Jan)', () => {
    const qs = ['2025Q4', '2026Q1', '2026Q2', '2026Q3', '2026Q4', '2027Q1'].map((quarter, i) => ({ quarter, revenue: 10 ** i }))
    expect(fiscalYearSum(qs, 2027)).toBe(10 + 100 + 1000 + 10000)
  })
})

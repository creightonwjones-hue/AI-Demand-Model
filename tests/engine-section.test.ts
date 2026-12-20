import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { BacktestReport } from '../src/engine/backtest'
import type { EngineBaseline } from '../src/engine/types'
import { engineSection, engineSummary } from '../src/explorer/engine-section'

const baselineFixture = JSON.parse(readFileSync('data/build/engine-baseline.json', 'utf8')) as EngineBaseline
const backtestFixture = JSON.parse(readFileSync('data/build/backtest.json', 'utf8')) as BacktestReport

describe('engineSummary', () => {
  const s = engineSummary(baselineFixture, backtestFixture)

  it('sums NVIDIA revenue by fiscal year next to consensus', () => {
    expect(s.nvidiaFy.map(x => x.fy)).toEqual([2027, 2028, 2029])
    expect(s.nvidiaFy[1].consensus).toBeCloseTo(726.23e9, -7) // Yahoo FY2028 average from series.csv
    expect(s.nvidiaFy[2].consensus).toBeUndefined()
    const fy27 = baselineFixture.nvidia.filter(q => q.quarter.startsWith('2026')).reduce((t, q) => t + q.revenue, 0)
    expect(s.nvidiaFy[0].model).toBeCloseTo(fy27, -3)
  })

  it('grosses modelled AI capex up to total capex and keeps reported quarters as reported', () => {
    const y26 = s.capex.find(c => c.year === 2026)!
    expect(y26.guidance).toBeCloseTo(730e9, -7)
    const share = baselineFixture.comparisons.aiCapexShare
    const expected = ['microsoft', 'alphabet', 'amazon', 'meta'].reduce((t, id) => t + baselineFixture.entities[id]
      .filter(r => r.quarter.startsWith('2026')).reduce((u, r) => u + (r.modelled ? r.capex / share : r.capex), 0), 0)
    expect(y26.model).toBeCloseTo(expected, -3)
  })

  it('reports the backtest per scored target with its best benchmark', () => {
    expect(s.backtest.every(b => typeof b.beatsAllBenchmarks === 'boolean')).toBe(true)
    expect(s.backtest.map(b => b.target)).not.toContain('anthropicRevenue') // no rows yet
    const nv = s.backtest.find(b => b.target === 'nvidiaRevenue')!
    expect(['naive', 'drift', 'Holt', 'damped ETS', 'ARIMA']).toContain(nv.bestBenchmark)
    const bench = Math.min(nv.naiveMape, nv.driftMape, nv.etsMape, nv.etsDampedMape, nv.arimaMape)
    expect(nv.beatsAllBenchmarks).toBe(nv.modelMape < bench)
    expect(engineSection(s)).toMatch(/<th class="num">ARIMA<\/th>/)
    expect(s.nvidiaBacktest.length).toBeGreaterThan(0)
    expect(new Set(s.nvidiaBacktest.map(r => r.quarter)).size).toBe(s.nvidiaBacktest.length)
  })

  it('lists simulated-quarter events and the supply-bound quarters', () => {
    expect(s.events.every(e => e.quarter >= baselineFixture.start && ['supply-bound', 'minsky-change', 'default'].includes(e.kind))).toBe(true)
    expect(s.supplyBoundQuarters).toEqual([...new Set(s.events.filter(e => e.kind === 'supply-bound').map(e => e.quarter))])
    expect(s.overfitWarning).toBe(false)
  })
})

describe('engine check: decisions mode and theory ablation', () => {
  const ablationFixture = JSON.parse(readFileSync('data/build/ablation.json', 'utf8'))
  const s = engineSummary(baselineFixture, backtestFixture, ablationFixture)
  it('reports the decisions mode and one ablation row per theory', () => {
    expect(['games', 'rules']).toContain(s.mode)
    expect(s.ablation!.length).toBe(ablationFixture.ablation.length)
    expect(s.gate!.pass).toBe(ablationFixture.gate.pass)
  })
  it('says which behaviour the page shows and lists kept theories', () => {
    const html = engineSection(s)
    expect(html).toMatch(s.mode === 'games' ? /strategic decisions/ : /simple rules/)
    expect(html).toMatch(/Theory ablation/)
    for (const r of ablationFixture.ablation.filter((x: { kept: boolean }) => x.kept)) expect(html).toContain(r.theory)
  })
})

describe('consensus capex growth check', () => {
  it('engine check shows consensus capex growth and says "none published" when absent', () => {
    const withCons = { ...baselineFixture, comparisons: { ...baselineFixture.comparisons,
      capexConsensusGrowth: [{ year: 2026, growth: 0.94 }, { year: 2027, growth: 0.28 }] } }
    const s = engineSummary(withCons, backtestFixture)
    expect(s.capexGrowth.map(r => r.year)).toEqual([2026, 2027, 2028])
    expect(s.capexGrowth[0].consensus).toBe(0.94)
    expect(s.capexGrowth[2].consensus).toBeUndefined()
    const y = (yr: number) => s.capex.find(c => c.year === yr)?.model ?? NaN
    expect(s.capexGrowth[1].model).toBeCloseTo(y(2027) / y(2026) - 1, 9)
    const html = engineSection(s)
    expect(html).toContain('Hyperscaler capex growth, model against consensus')
    expect(html).toContain('none published')
    expect(html).toMatch(/\+94%/)
    const none = engineSummary({ ...baselineFixture, comparisons: { ...baselineFixture.comparisons, capexConsensusGrowth: [] } }, backtestFixture)
    expect(none.capexGrowth.every(r => r.consensus === undefined)).toBe(true)
  })

  it('names the baseline turn events in one line', () => {
    const ev = { quarter: '2027Q2' as const, entityId: 'microsoft', kind: 'capex-turn' as const, reason: '2027Q2 Microsoft: turns cautious' }
    const s = engineSummary({ ...baselineFixture, events: [...baselineFixture.events.filter(x => !x.kind.startsWith('capex-')), ev] }, backtestFixture)
    expect(engineSection(s)).toMatch(/Turns in the baseline run: microsoft 2027Q2/)
    const quiet = engineSummary({ ...baselineFixture, events: baselineFixture.events.filter(x => !x.kind.startsWith('capex-')) }, backtestFixture)
    expect(engineSection(quiet)).toContain('No hyperscaler turns cautious in the baseline run.')
  })
})

describe('politics caveat', () => {
  it('engine check carries the politics caveat', () => {
    expect(engineSection(engineSummary(baselineFixture, backtestFixture))).toContain('State and federal data-centre politics barely existed before 2025; the backtest cannot test this part.')
  });
});

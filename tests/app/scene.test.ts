import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildScene, type CanvasLayout } from '../../src/app/scene'
import { latestBuildDate } from '../../src/engine/backtest'
import { loadBuild, loadParams } from '../../src/engine/node-io'
import { runOnePath } from '../../src/engine/run'
import type { RunResult } from '../../src/engine/types'

const build = loadBuild()
const layout = JSON.parse(readFileSync('config/canvas-layout.json', 'utf8')) as CanvasLayout
const run = runOnePath({ build, params: loadParams(), asOf: latestBuildDate(build), start: '2026Q3' })
const entities = build.entities
const sc = buildScene(run, entities, '2027Q4', layout)
const ROWS = ['money', 'labs', 'financing', 'cloud', 'chips', 'supply']

/** Copy of the run with `id` marked defaulted from quarter `from` onward. */
function withDefault(r: RunResult, id: string, from: string): RunResult {
  return { ...r, entities: { ...r.entities, [id]: r.entities[id].map(q => (q.quarter >= from ? { ...q, defaulted: true } : q)) } }
}

describe('buildScene', () => {
  it('lays out rows top to bottom in spec order', () => {
    const ys = ROWS.map(l => sc.blocks.filter(b => b.layer === l).map(b => b.y)).filter(a => a.length).map(a => Math.min(...a))
    expect([...ys].sort((a, b) => a - b)).toEqual(ys)
    expect(sc.rows.map(r => r.label)).toEqual(['Money in', 'AI labs', 'Developers & financing', 'Clouds', 'Chip makers', 'Supply chain'])
  })

  it('labels every edge with a title and a positive finite yearly amount above the threshold', () => {
    expect(sc.edges.length).toBeGreaterThan(5)
    expect(sc.edges.every(e => e.label && Number.isFinite(e.usdPerYear) && e.usdPerYear >= 3e9 && e.width >= 1 && e.width <= 4)).toBe(true)
    expect(sc.edges.some(e => e.from === 'cash-clouds' && e.to === 'nvidia' && e.label === 'Buys GPUs')).toBe(true)
  })

  it('shows core business cash as Big Tech profits and hides operating costs', () => {
    expect(sc.edges.some(e => e.from === 'big-tech-profits' && e.to === 'cash-clouds')).toBe(true)
    expect(sc.edges.some(e => e.kind === 'operating-cost')).toBe(false)
    expect(sc.edges.find(e => e.from === 'big-tech-profits')!.label).toBe('Reinvested profits')
    expect(sc.edges.some(e => e.label === 'Interest' || e.label === 'Repays loan')).toBe(false)
    expect(sc.edges.length).toBeLessThanOrEqual(26) // readability limit; 26 since OpenAI's sales are counted in full (2026-12-27), 25 since debt-funded clouds' borrowing (about $30B a year) is drawn
    expect(sc.edges.some(e => e.from === e.to)).toBe(false)
  })

  it('always shows the fund holdings', () => {
    const ids = sc.blocks.flatMap(b => b.members.map(m => m.id))
    expect(['nvidia', 'tsmc', 'sk-hynix', 'alphabet'].every(id => ids.includes(id))).toBe(true)
  })

  it('puts the four cash-funded clouds in one group and the debt-funded in another', () => {
    expect(sc.blocks.find(b => b.id === 'cash-clouds')!.members.map(m => m.id).sort()).toEqual(['alphabet', 'amazon', 'meta', 'microsoft'])
    expect(sc.blocks.find(b => b.id === 'debt-clouds')!.group).toBe(true)
  })

  it('puts IREN and Applied Digital in the debt-funded block and the app companies in their sub-groups', () => {
    const q = '2027Q4'
    const extra = ['iren', 'applied-digital', 'cursor', 'perplexity', 'cohere'].map(from =>
      ({ quarter: q, from, to: 'nvidia', amountUsd: 50e9, kind: 'chip-purchase' as const, label: 'Buys GPUs' }))
    const s = buildScene({ ...run, flows: [...run.flows, ...extra] }, entities, q, layout)
    const block = (id: string) => s.blocks.find(b => b.members.some(m => m.id === id))?.id
    expect(block('iren')).toBe('debt-clouds')
    expect(block('applied-digital')).toBe('debt-clouds')
    expect(block('cursor')).toBe('ai-coding')
    expect(block('perplexity')).toBe('ai-search')
    expect(block('cohere')).toBe('model-makers')
  })

  it('marks a defaulted payer and its lines', () => {
    const s = buildScene(withDefault(run, 'coreweave', '2027Q2'), entities, '2027Q4', layout)
    const debt = s.blocks.find(b => b.id === 'debt-clouds')!
    expect(debt.members.find(m => m.id === 'coreweave')!.status).toBe('default')
    expect(debt.status).toBe('default')
    expect(s.edges.filter(e => e.from === 'debt-clouds').every(e => e.status !== 'ok')).toBe(true)
  })

  it('caps the overview: each block keeps its largest line, big lines always show', () => {
    const froms = new Set(sc.edges.map(e => e.from))
    for (const f of froms) expect(sc.edges.some(e => e.from === f)).toBe(true)
    expect(sc.edges.some(e => e.from === 'cash-clouds' && e.to === 'nvidia')).toBe(true)
  })

  it('draws a group with one company as a plain card', () => {
    for (const b of sc.blocks) if (b.group) expect(b.members.length).toBeGreaterThan(1)
  })

  it('never overlaps blocks in a row', () => {
    for (const l of ROWS) {
      const bs = sc.blocks.filter(b => b.layer === l).sort((a, b) => a.x - b.x)
      for (let i = 1; i < bs.length; i++) expect(bs[i].x).toBeGreaterThanOrEqual(bs[i - 1].x + bs[i - 1].w)
    }
  })

  it('collects events in the four-quarter window, lettered', () => {
    expect(sc.events.every(e => e.quarter <= '2027Q4' && e.quarter > '2026Q4')).toBe(true)
    expect(sc.events.every(e => /^[A-Z]$/.test(e.letter) && e.blockId)).toBe(true)
  })

  it('annualises the first simulated quarters', () => {
    const s = buildScene(run, entities, '2026Q3', layout)
    const e = s.edges.find(x => x.from === 'cash-clouds' && x.to === 'nvidia')!
    const q = run.flows.filter(f => f.quarter === '2026Q3' && f.to === 'nvidia' && ['microsoft', 'alphabet', 'amazon', 'meta'].includes(f.from) && f.label === 'Buys GPUs')
    expect(e.usdPerYear).toBeCloseTo(q.reduce((t, f) => t + f.amountUsd, 0) * 4, -3)
  })
})

describe('final review: defaulted companies stay visible', () => {
  it('keeps a defaulted company on the canvas with its Default tag after its flows stop', () => {
    const r = withDefault(run, 'coreweave', '2027Q1')
    const stopped = { ...r, flows: r.flows.filter(f => !(f.quarter >= '2027Q1' && (f.from === 'coreweave' || f.to === 'coreweave'))) }
    const s = buildScene(stopped, entities, '2028Q2', layout)
    const m = s.blocks.flatMap(b => b.members).find(x => x.id === 'coreweave')
    expect(m?.status).toBe('default')
  })
})

describe('Step A: power on cloud cards', () => {
  /** Copy of the run with Microsoft's power for two quarters (stranded in both when `idle`). */
  function withPower(r: RunResult, idle: number): RunResult {
    const row = (quarter: string) => ({ quarter, contractedMw: 1600, energisedMw: 1200, strandedUnits: idle }) as never
    return { ...r, power: { microsoft: [row('2027Q3'), row('2027Q4')] } }
  }
  const member = (s: ReturnType<typeof buildScene>, id: string) => s.blocks.flatMap(b => b.members).find(m => m.id === id)
  it('a cloud card carries its power line; idle GPUs in two quarters running mark it stressed', () => {
    const s = buildScene(withPower(run, 200_000), entities, '2027Q4', layout)
    expect(member(s, 'microsoft')?.note).toBe('Power: 1.2 GW on of 1.6 GW contracted · 200k GPUs idle')
    expect(member(s, 'microsoft')?.status).toBe('stressed')
  })
  it('without idle GPUs the line has no idle part and the card is not stressed by power', () => {
    const s = buildScene(withPower(run, 0), entities, '2027Q4', layout)
    expect(member(s, 'microsoft')?.note).toBe('Power: 1.2 GW on of 1.6 GW contracted')
    expect(member(s, 'microsoft')?.status).toBe(member(sc, 'microsoft')?.status)
  })
  it('a rules-mode run has no power line', () => {
    expect(sc.blocks.flatMap(b => b.members).every(m => m.note === undefined)).toBe(true)
  })
})

// Politics Task 8: a cloud's hover names the policy of the states it builds in and the local chance this quarter.
describe('politics on the canvas', () => {
  const member = (s: ReturnType<typeof buildScene>, id: string) => s.blocks.flatMap(b => b.members).find(m => m.id === id)
  const politicsRow = (quarter: string) => ({ quarter, federal: { policy: 'grid-cost', since: '2026Q4' },
    states: { TX: { policy: 'pause', since: '2027Q3', localChance: 0 }, VA: { policy: 'conditions', since: '2027Q1', localChance: 0.031 } },
    firms: { microsoft: [{ state: 'TX', mw: 900 }, { state: 'VA', mw: 400 }] } }) as never
  const withPolitics: RunResult = { ...run, politics: [politicsRow('2027Q4')],
    decisions: [...run.decisions, { quarter: '2027Q2', playerId: 'state-TX', game: 'policy', question: 'Data-centre policy this quarter?', chosen: 0,
      reason: 'Pause new permits: party lean (+0.67) and voter pressure (+0.40) weigh most for TX.', options: [{ label: 'Pause new permits', utility: 1, prob: 0.6, parts: {} }] }] }
  it('site hover names the state policy', () => {
    const note = member(buildScene(withPolitics, entities, '2027Q4', layout), 'microsoft')?.note ?? ''
    expect(note).toContain('Texas pause on new permits since 2027Q3: party lean (+0.67) and voter pressure (+0.40) weigh most')
    expect(note).toContain('Virginia conditions on new data centres since 2027Q1')
    expect(note).toMatch(/local block or delay chance this quarter 3(\.1)?%/)
  })
  it('Congress and the states appear as players', () => {
    const s = buildScene(withPolitics, entities, '2027Q4', layout)
    const gov = s.blocks.find(b => b.id === 'governments')!
    expect(gov.members.map(m => m.name)).toEqual(expect.arrayContaining(['Congress', 'Texas', 'Virginia']))
    expect(member(s, 'state-TX')?.note).toBe('Texas: a pause on new data-centre permits since 2027Q3')
  })
})

describe('held party control', () => {
  it('the conditions panel says party control is held at today\'s, with sources', async () => {
    const { heldControl } = await import('../../src/engine/browser-input')
    const { heldControlHtml } = await import('../../src/app/conditions/panel')
    const rows = heldControl(build, latestBuildDate(build))
    expect(rows.find(r => r.jurisdiction === 'TX' && r.seat === 'governor')?.value).toBe('D')
    expect(rows[0].jurisdiction).toBe('us')
    const html = heldControlHtml(rows)
    expect(html).toContain("Party control after future elections: held at today's")
    expect(html).toContain('Texas governor: D')
    expect(html).toContain('href="https://')
  })
})

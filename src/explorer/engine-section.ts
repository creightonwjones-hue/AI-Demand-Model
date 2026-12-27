// "Engine check" section: a summary of the baseline engine run and its backtest. `engineSummary` is pure and runs at
// build time (prepare.ts); `engineSection` renders it in the page. Type-only imports keep Node code out of the bundle.
import type { QuarterKey } from '../data/schema';
import type { BacktestReport, BacktestTarget } from '../engine/backtest';
import { DEMAND_CASES } from '../engine/demand-cases';
import type { DemandCaseResult, LabEndingResult, LabShareResult, PriceCaseResult, PriceOutcome, BanCaseResult, PowerCaseResult, BanOutcome, EngineBaseline, EngineEvent } from '../engine/types';
import { escapeHtml as esc, formatUsd } from './format';

export interface EngineSummary {
  asOf: string;
  start: QuarterKey;
  nvidiaFy: { fy: number; model: number; consensus?: number }[];
  /** NVIDIA revenue by fiscal year under each demand case. */
  demandCases: DemandCaseResult[];
  /** What-ifs: an AI lab fails, by how it ends. */
  labEndings: LabEndingResult[];
  labShareCases: LabShareResult[];
  priceCases: PriceCaseResult[];
  banCases: BanCaseResult[];
  powerCases: PowerCaseResult[];
  capex: { year: number; model: number; guidance?: number }[];
  /** Growth of the four firms' combined capex by calendar year, model against analysts' consensus (a check only). */
  capexGrowth: { year: number; model: number; consensus?: number }[];
  /** Hyperscaler turn and re-acceleration events in the baseline run. */
  turns: { quarter: QuarterKey; entityId: string; kind: 'capex-turn' | 'capex-reaccelerate' }[];
  backtest: { target: BacktestTarget; modelMape: number; naiveMape: number; driftMape: number; etsMape: number;
    etsDampedMape: number; arimaMape: number;
    bestBenchmark: string; beatsAllBenchmarks: boolean; n: number }[];
  /** One-quarter-ahead NVIDIA revenue from each backtest origin, against what was reported. */
  nvidiaBacktest: { quarter: QuarterKey; actual: number; model: number }[];
  supplyBoundQuarters: QuarterKey[];
  events: EngineEvent[];
  overfitWarning: boolean;
  fitMape?: number;
  holdoutMape?: number;
  /** Which behaviour the baseline used: phase 4 strategic decisions ('games') or the phase 2 rules. */
  mode: 'games' | 'rules';
  ablation?: AblationReport['ablation'];
  gate?: { pass: boolean; failing: string[]; gamesHoldoutMape: number; rulesHoldoutMape: number };
}

/** data/build/ablation.json (scripts/engine/ablate.ts). */
export interface AblationReport {
  ablation: { theory: string; validationWith: number; validationWithout: number; kept: boolean }[];
  gate: { pass: boolean; failing: string[]; gamesHoldoutMape: number; rulesHoldoutMape: number };
}

const FISCAL_YEARS = [2027, 2028, 2029];
const CAPEX_YEARS = [2026, 2027, 2028, 2029];
const GROWTH_YEARS = [2026, 2027, 2028];
const HYPERSCALERS = ['microsoft', 'alphabet', 'amazon', 'meta'];
const EVENT_KINDS = new Set<EngineEvent['kind']>(['supply-bound', 'minsky-change', 'default']);

export function engineSummary(baseline: EngineBaseline, backtest: BacktestReport & { calibration?: { fitMape: number; holdoutMape: number }; decisionsMode?: 'games' | 'rules' },
  ablation?: AblationReport): EngineSummary {
  const cmp = baseline.comparisons;
  // NVIDIA fiscal year fy runs Feb fy−1 to Jan fy: the calendar quarters of fy−1 (their midpoints fall inside it).
  const nvidiaFy = FISCAL_YEARS.map(fy => ({
    fy,
    model: baseline.nvidia.filter(q => q.quarter.startsWith(String(fy - 1))).reduce((t, q) => t + q.revenue, 0),
    consensus: cmp.nvidiaRevenueConsensus.find(c => c.fy === fy)?.usd,
  }));
  // Reported quarters hold total capex; simulated quarters hold AI capex, grossed up by the AI share.
  const yearCapex = (year: number) => HYPERSCALERS.reduce((t, id) => t + (baseline.entities[id] ?? [])
    .filter(r => r.quarter.startsWith(String(year)))
    .reduce((u, r) => u + (r.modelled ? r.capex / cmp.aiCapexShare : r.capex), 0), 0);
  const capex = CAPEX_YEARS.map(year => ({ year, model: yearCapex(year), guidance: cmp.capexGuidance.find(g => g.year === year)?.usd }));
  const capexGrowth = GROWTH_YEARS.map(year => ({ year, model: yearCapex(year) / yearCapex(year - 1) - 1,
    consensus: (cmp.capexConsensusGrowth ?? []).find(g => g.year === year)?.growth }));
  const turns = baseline.events.filter(e => e.quarter >= baseline.start && (e.kind === 'capex-turn' || e.kind === 'capex-reaccelerate'))
    .map(e => ({ quarter: e.quarter, entityId: e.entityId, kind: e.kind as 'capex-turn' | 'capex-reaccelerate' }));
  const rows = Object.entries(backtest.summary)
    .filter(([, v]) => v.n > 0)
    .map(([target, v]) => {
      const bench: [string, number][] = [['naive', v.naiveMape], ['drift', v.driftMape], ['Holt', v.etsMape],
        ['damped ETS', v.etsDampedMape], ['ARIMA', v.arimaMape]];
      const best = bench.reduce((a, b) => (b[1] < a[1] ? b : a));
      return { target: target as BacktestTarget, modelMape: v.modelMape, naiveMape: v.naiveMape, driftMape: v.driftMape,
        etsMape: v.etsMape, etsDampedMape: v.etsDampedMape, arimaMape: v.arimaMape, bestBenchmark: best[0], beatsAllBenchmarks: v.beatsAllBenchmarks, n: v.n };
    });
  const nvidiaBacktest = backtest.rows
    .filter(r => r.target === 'nvidiaRevenue' && r.horizon === 1)
    .map(r => ({ quarter: r.quarter, actual: r.actual, model: r.model }))
    .sort((a, b) => a.quarter.localeCompare(b.quarter));
  const events = baseline.events.filter(e => e.quarter >= baseline.start && EVENT_KINDS.has(e.kind));
  return {
    mode: backtest.decisionsMode ?? 'rules',
    ...(ablation ? { ablation: ablation.ablation, gate: { pass: ablation.gate.pass, failing: ablation.gate.failing, gamesHoldoutMape: ablation.gate.gamesHoldoutMape, rulesHoldoutMape: ablation.gate.rulesHoldoutMape } } : {}),
    asOf: baseline.asOf, start: baseline.start, nvidiaFy, demandCases: cmp.demandCases ?? [], labEndings: cmp.labEndings ?? [], labShareCases: cmp.labShareCases ?? [], priceCases: cmp.priceCases ?? [], banCases: cmp.banCases ?? [], powerCases: cmp.powerCases ?? [], capex, capexGrowth, turns, backtest: rows, nvidiaBacktest,
    supplyBoundQuarters: [...new Set(events.filter(e => e.kind === 'supply-bound').map(e => e.quarter))],
    events, overfitWarning: baseline.overfitWarning,
    fitMape: backtest.calibration?.fitMape, holdoutMape: backtest.calibration?.holdoutMape,
  };
}

// ---------- rendering ----------

const TARGET_LABEL: Record<BacktestTarget, string> = {
  nvidiaRevenue: 'NVIDIA revenue', nvidiaDataCenter: 'NVIDIA Data Center revenue',
  hyperscalerCapex: 'Hyperscaler capex (4 cash-funded)', anthropicRevenue: 'Anthropic revenue',
};
const EVENT_LABEL: Record<string, string> = { 'supply-bound': 'Supply limit', 'minsky-change': 'Financing stance', default: 'Default' };
const pct = (v: number) => `${v.toFixed(1)}%`;
const gap = (model: number, ref?: number) => (ref ? `${model >= ref ? '+' : ''}${(((model - ref) / ref) * 100).toFixed(0)}%` : '—');

/** Two-line chart (model dashed, reference solid) with labelled x ticks; values in USD. */
function lineChart(points: { x: string; a?: number; b: number }[], labels: { a: string; b: string }, aria: string): string {
  const W = 560, H = 170, L = 52, R = 30, T = 12, B = 26;
  const vals = points.flatMap(p => (p.a === undefined ? [p.b] : [p.a, p.b]));
  const max = Math.max(...vals) * 1.08, min = 0;
  const x = (i: number) => L + (points.length === 1 ? 0 : (i / (points.length - 1)) * (W - L - R));
  const y = (v: number) => T + (1 - (v - min) / (max - min || 1)) * (H - T - B);
  const path = (k: 'a' | 'b') => points.map((p, i) => (p[k] === undefined ? null : [x(i), y(p[k]!)] as const))
    .reduce((d, pt, i, arr) => (pt ? `${d}${arr[i - 1] ? 'L' : 'M'}${pt[0].toFixed(1)} ${pt[1].toFixed(1)}` : d), '');
  const ticks = [0, 0.5, 1].map(f => min + f * (max - min));
  const every = Math.max(1, Math.ceil(points.length / 8));
  return `<figure class="echart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
    ${ticks.map(t => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="yt" x="${L - 6}" y="${(y(t) + 3.5).toFixed(1)}">${esc(formatUsd(t))}</text>`).join('')}
    ${points.map((p, i) => (i % every === 0 || i === points.length - 1 ? `<text class="xt${i === points.length - 1 ? ' end' : ''}" x="${x(i).toFixed(1)}" y="${H - 8}">${esc(p.x)}</text>` : '')).join('')}
    <path class="ref" d="${path('a')}"/><path class="mod" d="${path('b')}"/>
    ${points.map((p, i) => `<circle class="mod" cx="${x(i).toFixed(1)}" cy="${y(p.b).toFixed(1)}" r="2.4"><title>${esc(`${p.x}: model ${formatUsd(p.b)}${p.a !== undefined ? `, ${labels.a.toLowerCase()} ${formatUsd(p.a)}` : ''}`)}</title></circle>`).join('')}
  </svg><figcaption><span class="k ref"></span>${esc(labels.a)}<span class="k mod"></span>${esc(labels.b)}</figcaption></figure>`;
}

/** Runs of consecutive quarters with the same firm and reason become one line (quarter–until). */
function collapse(events: EngineEvent[]): (EngineEvent & { until: QuarterKey })[] {
  const out: (EngineEvent & { until: QuarterKey })[] = [];
  const next = (q: QuarterKey): QuarterKey => (q[5] === '4' ? `${Number(q.slice(0, 4)) + 1}Q1` : `${q.slice(0, 5)}${Number(q[5]) + 1}`) as QuarterKey;
  for (const e of events) {
    const run = out.find(r => r.entityId === e.entityId && r.reason === e.reason && next(r.until) === e.quarter);
    if (run) run.until = e.quarter; else out.push({ ...e, until: e.quarter });
  }
  return out;
}

export function engineSection(s: EngineSummary): string {
  const fyRows = s.nvidiaFy.map(r => `<tr><td>FY${r.fy}</td><td class="num" data-label="Model">${formatUsd(r.model)}</td>
    <td class="num" data-label="Consensus">${r.consensus ? formatUsd(r.consensus) : '<span class="muted">none published</span>'}</td>
    <td class="num" data-label="Model vs consensus">${gap(r.model, r.consensus)}</td></tr>`).join('');
  const capexRows = s.capex.map(r => `<tr><td>${r.year}</td><td class="num" data-label="Model">${formatUsd(r.model)}</td>
    <td class="num" data-label="Guidance">${r.guidance ? formatUsd(r.guidance) : '<span class="muted">none given</span>'}</td>
    <td class="num" data-label="Model vs guidance">${gap(r.model, r.guidance)}</td></tr>`).join('');
  const sgn = (x: number) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`;
  const growthRows = s.capexGrowth.map(r => `<tr><td>${r.year}</td><td class="num" data-label="Model">${Number.isFinite(r.model) ? sgn(r.model) : '—'}</td>
    <td class="num" data-label="Consensus">${r.consensus !== undefined ? sgn(r.consensus) : '<span class="muted">none published</span>'}</td></tr>`).join('');
  const POLITICS_CAVEAT = 'State and federal data-centre politics barely existed before 2025; the backtest cannot test this part.';
  const turnLine = s.turns.length
    ? `Turns in the baseline run: ${s.turns.map(t => `${t.entityId} ${t.quarter}${t.kind === 'capex-reaccelerate' ? ' (speeds back up)' : ''}`).join('; ')}.`
    : 'No hyperscaler turns cautious in the baseline run.';
  const btRows = s.backtest.map(b => `<tr><td>${esc(TARGET_LABEL[b.target])}</td>
    <td class="num" data-label="Model">${pct(b.modelMape)}</td><td class="num" data-label="Naive">${pct(b.naiveMape)}</td>
    <td class="num" data-label="Drift">${pct(b.driftMape)}</td><td class="num" data-label="Holt">${pct(b.etsMape)}</td>
    <td class="num" data-label="Damped ETS">${pct(b.etsDampedMape)}</td><td class="num" data-label="ARIMA">${pct(b.arimaMape)}</td>
    <td class="num" data-label="Scored">${b.n}</td>
    <td data-label="Result">${b.beatsAllBenchmarks ? `<span class="badge" data-tone="good">Beats all five</span>` : `<span class="badge" data-tone="warn">Loses to ${esc(b.bestBenchmark)}</span>`}</td></tr>`).join('');
  const byKind = (k: string) => collapse(s.events.filter(e => e.kind === k));
  const eventGroups = ['default', 'minsky-change', 'supply-bound'].map(k => {
    const list = byKind(k);
    if (!list.length) return `<div class="note"><h4>${EVENT_LABEL[k]}s</h4><p class="muted">None in the baseline run.</p></div>`;
    const shown = list.slice(0, 12);
    return `<div class="note"><h4>${EVENT_LABEL[k]}s</h4><ul class="events">${shown.map(e =>
      `<li><span class="mono q">${esc(e.quarter === e.until ? e.quarter : `${e.quarter}–${e.until}`)}</span> <b>${esc(e.entityId)}</b> ${esc(e.reason)}</li>`).join('')}</ul>
      ${list.length > shown.length ? `<p class="foot">and ${list.length - shown.length} more.</p>` : ''}</div>`;
  }).join('');
  const fit = s.fitMape !== undefined && s.holdoutMape !== undefined
    ? `Calibration error ${pct(s.fitMape)} on the fit years (2023–2025) and ${pct(s.holdoutMape)} on held-out 2026.` : '';

  return `
  <section id="engine">
    <div class="sh"><h2>Engine check</h2><span class="early">Early version: ${s.mode === 'games' ? 'strategic decisions' : 'simple rules'}, not yet validated</span>
      <p>One baseline run of the engine from ${esc(s.start)}, using what was public on ${esc(s.asOf)}, set against analyst
      consensus, company guidance and a backtest. ${fit}${s.overfitWarning ? ' <b class="warn">Held-out error is more than twice the fit error: the calibration may be overfitted.</b>' : ''}</p></div>

    <div class="egrid">
      <div><h3>NVIDIA revenue by fiscal year</h3>
        ${lineChart(s.nvidiaFy.map(r => ({ x: `FY${r.fy}`, a: r.consensus, b: r.model })), { a: 'Consensus', b: 'Model' }, 'NVIDIA revenue by fiscal year, model against consensus')}
        <div class="scroll"><table class="t stack"><thead><tr><th>Fiscal year</th><th class="num">Model</th><th class="num">Consensus</th><th class="num">Model vs consensus</th></tr></thead><tbody>${fyRows}</tbody></table></div>
        <p class="foot">Fiscal years run February to January. Consensus is the Yahoo analyst mean.</p></div>
      <div><h3>Hyperscaler capex by calendar year</h3>
        <div class="scroll"><table class="t stack"><thead><tr><th>Year</th><th class="num">Model</th><th class="num">Guidance</th><th class="num">Model vs guidance</th></tr></thead><tbody>${capexRows}</tbody></table></div>
        <p class="foot">Microsoft, Alphabet, Amazon and Meta together; guidance ranges use the midpoint. Modelled AI capex is grossed up to
        total capex at the model's AI share.</p></div>
      <div><h3>Hyperscaler capex growth, model against consensus</h3>
        <div class="scroll"><table class="t stack"><thead><tr><th>Year</th><th class="num">Model</th><th class="num">Consensus</th></tr></thead><tbody>${growthRows}</tbody></table></div>
        <p class="foot">Growth of the four firms' combined capex on the year before. Consensus is shown as a check; the model is never
        fitted to it. ${esc(turnLine)} ${esc(POLITICS_CAVEAT)}</p></div>
    </div>

    ${casesBlock(s)}
    ${pricesBlock(s)}
    ${powerBlock(s)}
    ${bansBlock(s)}
    ${labSharesBlock(s)}
    ${endingsBlock(s)}
    <h3>Backtest</h3>
    <p class="foot lead">Average error (MAPE) one to eight quarters ahead, from each quarter 2023Q1–2026Q2, starting from what was public
      45 days after the quarter ended. Later conditions and deals follow what actually happened. Benchmarks: naive (last value),
      drift (recent average change), Holt (smoothed trend), damped ETS (smoothed trend that levels off) and ARIMA (the
      best-fitting standard time-series model); the model must beat all five.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Target</th><th class="num">Model</th><th class="num">Naive</th><th class="num">Drift</th><th class="num">Holt</th><th class="num">Damped ETS</th><th class="num">ARIMA</th><th class="num">Scored</th><th>Result</th></tr></thead><tbody>${btRows}</tbody></table></div>
    <div class="echart-wide">${lineChart(s.nvidiaBacktest.map(r => ({ x: r.quarter, a: r.actual, b: r.model })), { a: 'Reported', b: 'Model, one quarter ahead' }, 'NVIDIA revenue one quarter ahead, model against reported')}</div>

    <h3>What happened in the baseline run</h3>
    <div class="covnotes ev">${eventGroups}</div>
    ${ablationBlock(s)}
    <div class="note"><p>${s.mode === 'games'
      ? 'Company behaviour here is strategic decisions: each quarter hyperscalers, clouds, labs, venture investors, NVIDIA, suppliers and the US government choose from real options by small solved games, using only the finance and economics theories that improved the error on validation quarters (2025Q3–Q4); 2026 is kept for the backtest gate. Ranges of outcomes arrive in phase 6, and credit contagion between firms in phase 5.'
      : 'Company behaviour here is simple rules: clouds extend their recent spending, labs buy the compute their revenue needs, and firms borrow or default mechanically. The strategic version did not pass the backtest gate. Credit contagion between firms arrives in phase 5.'}</p></div>
  </section>`;
}

/** NVIDIA revenue under the three demand cases, with what each rests on. */
function casesBlock(s: EngineSummary): string {
  if (!s.demandCases.length) return '';
  const years = s.demandCases[0].nvidiaFy.map(y => y.fy);
  const rows = s.demandCases.map(r => {
    const c = DEMAND_CASES.find(x => x.id === r.id)!;
    return `<tr><td><b>${esc(c.name)}</b></td>${r.nvidiaFy.map(y => `<td class="num" data-label="FY${y.fy}">${formatUsd(y.usd)}</td>`).join('')}
      <td class="num" data-label="FY${years.at(-1)} from a lower / higher start">${r.lastFyIfStart?.low && r.lastFyIfStart.high ? `${formatUsd(r.lastFyIfStart.low)} / ${formatUsd(r.lastFyIfStart.high)}` : '<span class="muted">n/a</span>'}</td>
      <td class="num" data-label="AI lab sales, end of 2030">${formatUsd(r.aiSpendAtEnd)}</td>
      <td data-label="Defaults">${r.defaults.length ? esc(r.defaults.map(d => `${d.entityId} ${d.quarter}`).join(', ')) : '<span class="muted">none</span>'}</td>
      <td data-label="Rests on">${esc(c.note)}</td></tr>`;
  }).join('');
  return `<h3>NVIDIA revenue if AI demand growth fades slowly or fast</h3>
    <p class="foot lead">The later years depend mostly on this one assumption. These are cases, not odds: past booms and busts did not support putting
      a chance on any of them. Everything else on this page uses the slow case. OpenAI does not publish its sales, so the start uses press reports.
      Lower start: AI labs grow this quarter only as far as their latest reported run-rates. Higher start: OpenAI's sales counted the way Anthropic counts its own.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Growth fades</th>${years.map(y => `<th class="num">FY${y}</th>`).join('')}<th class="num">FY${years.at(-1)} from a lower / higher start</th><th class="num">AI lab sales a year, end of 2030</th><th>Defaults</th><th>Rests on</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

const SHARE_TEXT = {
  'leader-keeps-winning': ['The leading lab keeps winning', 'Anthropic takes 10% of its rivals’ sales every quarter'],
  'gemini-low': ['Gemini is smaller', '$1.2B of sales in 2026Q3 instead of $2.2B, from business market shares'],
  'gemini-high': ['Gemini is bigger', '$2.8B of sales in 2026Q3 instead of $2.2B, from business market shares'],
} as const;

/** Which AI labs' sales the forecast rests on, and what changes if the softest assumptions are wrong. */
function labSharesBlock(s: EngineSummary): string {
  if (!s.labShareCases.length) return '';
  const base = s.demandCases.find(c => c.id === 'slow')?.nvidiaFy;
  const years = s.labShareCases[0].nvidiaFy.map(y => y.fy);
  const row = (name: string, xs: { fy: number; usd: number }[], what: string) =>
    `<tr><td><b>${name}</b></td>${xs.map(y => `<td class="num" data-label="FY${y.fy}">${formatUsd(y.usd)}</td>`).join('')}<td data-label="What changes">${what}</td></tr>`;
  return `<h3>NVIDIA revenue if the AI labs’ sales are split differently</h3>
    <p class="foot lead">Sales behind the forecast, 2026Q3: Anthropic $17.0B (reported), OpenAI $10.0B (press reports), Gemini about $2.2B (our estimate from
      Google’s token counts, without app subscriptions) and Grok about $0.7B (one analyst’s estimate). Meta publishes nothing for Muse, so it counts as zero.
      Each lab is assumed to keep its share.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>If</th>${years.map(y => `<th class="num">FY${y}</th>`).join('')}<th>What changes</th></tr></thead><tbody>${
      base ? row('As forecast', base, 'The slow case above') : ''}${s.labShareCases.map(r => row(SHARE_TEXT[r.id][0], r.nvidiaFy, SHARE_TEXT[r.id][1])).join('')}</tbody></table></div>`;
}

/** How much of the forecast rests on NVIDIA keeping its prices. */
function pricesBlock(s: EngineSummary): string {
  if (!s.priceCases.length) return '';
  const fy = s.demandCases[0]?.nvidiaFy.at(-1)?.fy, cell = (label: string, o: PriceOutcome) =>
    `<td class="num" data-label="${label}">${formatUsd(o.lastFyUsd)} at ${Math.round(o.lowestMargin * 100)}%</td>`;
  return `<h3>NVIDIA if chip prices fall</h3>
    <p class="foot lead">Chip prices rise only while NVIDIA’s sales set records. Below the record, prices fall 0.45% for each 1% sales are down, as in NVIDIA’s own
      slumps of 2018 and 2022, and unsold chips are written off. Each cell shows FY${fy} revenue and the lowest quarterly gross margin on the way (75% today).</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Demand growth fades</th><th class="num">Prices never fall</th><th class="num">As forecast</th><th class="num">Prices fall 0.8% per 1%, like Micron in 2019</th></tr></thead><tbody>${
      s.priceCases.map(c => `<tr><td><b>${c.demand[0].toUpperCase()}${c.demand.slice(1)}</b></td>${cell('Prices never fall', c.fixed)}${cell('As forecast', c.used)}${cell('Like Micron in 2019', c.steep)}</tr>`).join('')}</tbody></table></div>`;
}

/** How much of the forecast rests on local bans and cancelled projects. */
function powerBlock(s: EngineSummary): string {
  if (!s.powerCases.length) return '';
  const fy = s.demandCases[0]?.nvidiaFy ?? [];
  const names = [['low', 'Slow building (Goldman Sachs)'], ['main', 'Halfway (used here)'], ['high', 'Fast building (SemiAnalysis)'], ['none', 'No limit on building']] as const;
  return `<h3>NVIDIA by how fast data centres get built</h3>
    <p class="foot lead">A new chip needs power. Goldman Sachs expects 32 GW of new data centres in 2027, SemiAnalysis 51 GW; the model runs halfway between. SemiAnalysis
      gives no figure after 2027, so its 2027 pace is held. AI gets 80% of the new power (IEA: over three-quarters). NVIDIA revenue by fiscal year. Waits for a local grid connection still apply in every row. The backtest cannot check this limit.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Demand growth fades</th><th>New data centres</th>${fy.map(y => `<th class="num">FY${y.fy}</th>`).join('')}</tr></thead><tbody>${
      s.powerCases.flatMap(c => names.map(([k, label]) => `<tr><td><b>${c.demand[0].toUpperCase()}${c.demand.slice(1)}</b></td><td data-label="New data centres">${label}</td>${
        c[k].map((usd, i) => `<td class="num" data-label="FY${fy[i]?.fy}">${formatUsd(usd)}</td>`).join('')}</tr>`)).join('')}</tbody></table></div>`;
}

function bansBlock(s: EngineSummary): string {
  if (!s.banCases.length) return '';
  const fy = s.demandCases[0]?.nvidiaFy ?? [], cols = [['none', 'No opposition'], ['now', 'As forecast'], ['spread', 'Bans reach 3 times as much'], ['pause', 'Two-year national pause']] as const;
  const cell = (label: string, o: BanOutcome) => `<td class="num" data-label="${label}">${formatUsd(o.totalUsd)}, ${Math.round(o.mostHeldGw)} GW missing</td>`;
  return `<h3>NVIDIA if towns and states block data centres</h3>
    <p class="foot lead">Places with a local ban hold 14.6% of the planned US pipeline (BloombergNEF, December 2026). Banned, delayed and cancelled projects arrive late or never,
      which leaves less power for new chips. Projects already being built are not affected, so the effect starts in 2028. Each cell shows revenue over FY${fy[0]?.fy}–${fy.at(-1)?.fy} and the most power missing at once. What-ifs, not predictions.
      The backtest cannot check this, because these bans barely existed before 2025.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Demand growth fades</th>${cols.map(c => `<th class="num">${c[1]}</th>`).join('')}</tr></thead><tbody>${
      s.banCases.map(c => `<tr><td><b>${c.demand[0].toUpperCase()}${c.demand.slice(1)}</b></td>${cols.map(k => cell(k[1], c[k[0]])).join('')}</tr>`).join('')}</tbody></table></div>`;
}

const ENDING_TEXT = {
  shrinks: ['Shrinks', 'Goes bankrupt but keeps running: loses 15% of its customers’ spending and cannot grow for six quarters'],
  bought: ['Gets bought', 'Its largest big-tech backer takes it over and moves the work to its own data centres; some customers leave'],
  closes: ['Shuts down', 'Stops completely; customers take a year to move'],
} as const;

/** NVIDIA revenue if an AI lab fails, by how it ends. */
function endingsBlock(s: EngineSummary): string {
  if (!s.labEndings.length) return '';
  const base = s.demandCases.find(c => c.id === 'slow')?.nvidiaFy;
  const years = s.labEndings[0].nvidiaFy.map(y => y.fy);
  const cells = (xs: { fy: number; usd: number }[]) => xs.map(y => `<td class="num" data-label="FY${y.fy}">${formatUsd(y.usd)}</td>`).join('');
  const lostLabel = `FY${years.at(-1)} if 10% / 50% is lost`;
  const rows = s.labEndings.map(r => `<tr><td><b>${r.lab === 'openai' ? 'OpenAI' : 'Anthropic'}: ${ENDING_TEXT[r.ending][0].toLowerCase()}</b></td>${cells(r.nvidiaFy)}
      <td class="num" data-label="${lostLabel}">${formatUsd(r.lastFyIfLost.low)} / ${formatUsd(r.lastFyIfLost.high)}</td>
      <td data-label="What happens">${ENDING_TEXT[r.ending][1]}</td></tr>`).join('');
  return `<h3>NVIDIA revenue if an AI lab fails</h3>
    <p class="foot lead">What-ifs, not predictions: the lab is made to fail in ${esc(s.labEndings[0].quarter)}. No AI lab this size has failed, so there are no odds.
      A quarter of the spending the lab loses is assumed to disappear and the rest to move to its rivals; the second-last column shows 10% and 50% instead.
      Customers can move to the other labs in the model: Anthropic, OpenAI, Gemini or Grok. Differences of a few percent between rows are noise.</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>If</th>${years.map(y => `<th class="num">FY${y}</th>`).join('')}<th class="num">${lostLabel}</th><th>What happens</th></tr></thead><tbody>${
      base ? `<tr><td><b>No lab fails</b></td>${cells(base)}<td class="num" data-label="${lostLabel}"><span class="muted">n/a</span></td><td data-label="What happens">The slow case above</td></tr>` : ''}${rows}</tbody></table></div>`;
}

/** Which theories survived ablation: held-out (2026) error with every theory on, and with each one switched off. */
function ablationBlock(s: EngineSummary): string {
  if (!s.ablation?.length) return '';
  const rows = [...s.ablation].sort((a, b) => Number(b.kept) - Number(a.kept) || (b.validationWithout - b.validationWith) - (a.validationWithout - a.validationWith))
    .map(r => `<tr><td>${esc(r.theory)}</td><td class="num">${pct(r.validationWithout)}</td><td class="num">${r.validationWithout - r.validationWith >= 0 ? '+' : '−'}${Math.abs(r.validationWithout - r.validationWith).toFixed(1)} pts</td><td>${r.kept ? '<b>Kept</b>' : 'Off'}</td></tr>`).join('');
  const gate = s.gate ? `Backtest gate ${s.gate.pass ? 'passed' : `failed (${esc(s.gate.failing.join(', '))})`}: held-out error ${pct(s.gate.gamesHoldoutMape)} with strategic decisions against ${pct(s.gate.rulesHoldoutMape)} with simple rules.` : '';
  return `<h3>Theory ablation</h3>
    <p class="foot lead">Each finance and economics theory is a switch. A theory is kept only if switching it off makes the error on the
      2025Q3–Q4 validation quarters worse by at least half a point (with every theory on, it is ${pct(s.ablation[0].validationWith)}). Parameters are fitted on
      quarters up to 2025Q2, and 2026 is used only for the gate. ${gate}</p>
    <div class="scroll"><table class="t stack"><thead><tr><th>Theory</th><th class="num">Validation error without it</th><th class="num">Change</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

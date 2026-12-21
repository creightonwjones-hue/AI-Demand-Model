/**
 * Seal a probabilistic forecast (validation report 2026-12-21, recommendation 1). Run once: writes
 * forecasts/<date>-sealed.json and its SHA-256; commit both before the forecast quarters are reported, never edit them.
 * Point = the shipped settings; quantiles = weighted over the ABC posterior particles (settings uncertainty only — no
 * shocks to conditions — so the ranges understate true uncertainty; that is stated in the file).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { latestBuildDate, modelled, type BacktestTarget } from '../../src/engine/backtest-paths';
import { asOfView } from '../../src/engine/asof';
import { makeGrid } from '../../src/engine/grid';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { runOnePath } from '../../src/engine/run';
import type { EngineParams } from '../../src/engine/types';

export function weightedQuantile(xs: number[], ws: number[], q: number): number {
  const o = xs.map((x, i) => [x, ws[i]] as const).sort((a, b) => a[0] - b[0]);
  const total = o.reduce((t, [, w]) => t + w, 0);
  let c = 0;
  for (const [x, w] of o) { c += w; if (c >= q * total - 1e-12) return x; }
  return o[o.length - 1][0];
}

const TARGETS: BacktestTarget[] = ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex'];
const QUARTERS = ['2026Q4', '2027Q1', '2027Q2', '2027Q3', '2027Q4'];
const HYPERSCALERS = ['microsoft', 'alphabet', 'amazon', 'meta'];
const DEBT_CLOUDS = ['oracle', 'coreweave', 'nebius', 'lambda'];

function main(out: string) {
  if (existsSync(out)) throw new Error(`${out} exists: a sealed forecast is never rewritten`);
  const build = loadBuild(), params = loadParams(), theories = loadTheories(), grid = makeGrid();
  const asOf = latestBuildDate(build), view = asOfView(build, asOf);
  const start = grid.quarters.find(q => !view.fact('nvidia', 'revenue', q) && grid.quarters.slice(0, grid.idx(q)).some(p => view.fact('nvidia', 'revenue', p)))!;
  const post = JSON.parse(readFileSync('config/engine-param-posterior.json', 'utf8'));
  const withValues = (v: Record<string, number>): EngineParams => {
    const p = structuredClone(params) as any;
    for (const [k, x] of Object.entries(v)) if (p[k]) p[k].value = x;
    return p;
  };
  const inWindow = (q: string) => QUARTERS.includes(q);
  const runs = [{ params, weight: 0 }, ...post.particles.map((x: any) => ({ params: withValues(x.values), weight: x.weight }))]
    .map(({ params: p, weight }) => {
      const r = runOnePath({ build, params: p, asOf, start, theories });
      const ev = r.events.filter(e => inWindow(e.quarter));
      return { weight, p, r, ev };
    });
  const [shipped, ...particles] = runs, w = particles.map(x => x.weight);
  const series = Object.fromEntries(TARGETS.map(t => [t, QUARTERS.map(q => {
    const i = grid.idx(q), xs = particles.map(x => modelled(x.r, t, i, x.p));
    return { quarter: q, point: modelled(shipped.r, t, i, shipped.p),
      q10: weightedQuantile(xs, w, 0.1), q50: weightedQuantile(xs, w, 0.5), q90: weightedQuantile(xs, w, 0.9) };
  })]));
  const prob = (f: (ev: typeof shipped.ev) => boolean) => particles.reduce((t, x) => t + (f(x.ev) ? x.weight : 0), 0) / w.reduce((a, b) => a + b, 0);
  const events = {
    capexTurn: Object.fromEntries(HYPERSCALERS.map(id => [id, prob(ev => ev.some(e => e.entityId === id && e.kind === 'capex-turn'))])),
    default: Object.fromEntries(DEBT_CLOUDS.map(id => [id, prob(ev => ev.some(e => e.entityId === id && e.kind === 'default'))])),
    equityRaise: Object.fromEntries(DEBT_CLOUDS.map(id => [id, prob(ev => ev.some(e => e.entityId === id && e.kind === 'equity-raise'))])),
  };
  const doc = {
    sealed: new Date().toISOString().slice(0, 10), asOf, start, window: QUARTERS, unit: 'USD per quarter',
    model: { theories: Object.entries(theories.theories).filter(([, t]) => t.enabled).map(([k]) => k).sort(),
      posteriorParticles: particles.length, posteriorComputed: post.computed },
    series, events,
    method: 'point = shipped settings (config/engine-params.json); q10/q50/q90 = weighted quantiles over the ABC posterior '
      + 'particles (config/engine-param-posterior.json). Settings uncertainty only: conditions follow their central paths, '
      + 'so the ranges understate true uncertainty. Event probabilities = posterior weight of particles with at least one such event in the window.',
    scoring: {
      actuals: 'value as first reported (first vintage in data/build/financials.json after each quarter); hyperscalerCapex = sum of Microsoft, Alphabet, Amazon and Meta capex',
      rules: [
        'pinball (quantile) loss at 0.1, 0.5 and 0.9 per series and quarter, averaged; lower is better (approximates CRPS)',
        'coverage of the 80% interval [q10, q90]: share of the 15 series-quarters inside it (target 80%)',
        'absolute percentage error of point and q50, compared with naive, drift and ETS benchmarks fitted on data known at asOf',
        'Brier score for each event probability (1 if it happened in the window, else 0); compared with a 50% no-information forecast',
      ],
      revisions: 'any later model version must be scored on the same rules against this file on the same quarters (parallel outcomes analysis); this file is never edited',
    },
  };
  const text = JSON.stringify(doc, null, 2) + '\n';
  writeFileSync(out, text);
  const sha256 = createHash('sha256').update(text).digest('hex');
  writeFileSync(out.replace(/\.json$/, '.sha256.json'), JSON.stringify({ file: out, sha256 }, null, 2) + '\n');
  console.log(`sealed ${out} sha256 ${sha256}`);
}

if (process.argv[1]?.endsWith('seal-forecast.ts')) main(process.argv[2] ?? `forecasts/${new Date().toISOString().slice(0, 10)}-sealed.json`);

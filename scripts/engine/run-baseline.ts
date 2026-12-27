/**
 * Baseline engine outputs for the site: data/build/engine-baseline.json (one path from the latest build date) and its
 * rules-mode reference. The rolling backtest and its scores (data/build/backtest.json) are written first by Python
 * (`aidm backtest`, Step P); the overfit warning is read from there. Deterministic, so CI can check freshness.
 *
 *   npm run engine:baseline
 */
import { buildConditions } from '../../src/engine/conditions';
import { asOfView } from '../../src/engine/asof';
import { loadBuild } from '../../src/engine/node-io';
import { readFileSync } from 'node:fs';
import { latestBuildDate } from '../../src/engine/backtest';
import { caseParams, caseResult, DEFAULT_CASE, DEMAND_CASES } from '../../src/engine/demand-cases';
import { startConditions, type StartCaseId } from '../../src/engine/start-cases';
import { labEndingCases } from '../../src/engine/lab-ending-cases';
import { labShareCases } from '../../src/engine/lab-share-cases';
import { powerCases } from '../../src/engine/power-cases';
import { banCases } from '../../src/engine/ban-cases';
import { priceCases } from '../../src/engine/price-cases';
import { makeGrid } from '../../src/engine/grid';
import { param } from '../../src/engine/params';
import { loadParams, loadTheories } from '../../src/engine/node-io';
import type { BaselineComparisons, EngineBaseline } from '../../src/engine/types';
import { runOnePath } from '../../src/engine/run';
import { baselineWarnings } from '../../src/engine/players/hyperscalers';
import { politicsWarnings } from '../../src/engine/politics/checks';
import { writeJson } from './json';

const build = loadBuild();
const params = loadParams();
const grid = makeGrid();
const asOf = latestBuildDate(build);
const view = asOfView(build, asOf);
const start = grid.quarters.find(q => !view.fact('nvidia', 'revenue', q) && grid.quarters.slice(0, grid.idx(q)).some(p => view.fact('nvidia', 'revenue', p)))!;

// The baseline follows config/theories.json (games or rules); the rules version is kept too as the phase 2 reference.
const theories = loadTheories();
const rules = { ...theories, decisionsMode: 'rules' as const };
const run = runOnePath({ build, params, asOf, start, theories });
const rulesRun = runOnePath({ build, params, asOf, start, theories: rules });
const demandCases = DEMAND_CASES.map(c => {
  const p = caseParams(params, c.id), conditions = buildConditions(view, grid, asOf, { params: p });
  const r = c.id === DEFAULT_CASE ? run : runOnePath({ build, params: p, asOf, start, theories, conditions });
  if (r.invariantErrors.length) throw new Error(`demand case ${c.id}: ${r.invariantErrors[0]}`);
  const lastFyIfStart: { low?: number; high?: number } = {};
  for (const s of ['low', 'high'] as StartCaseId[]) {
    const other = startConditions(conditions, s, view, p, grid);
    if (other) lastFyIfStart[s] = caseResult(c.id, runOnePath({ build, params: p, asOf, start, theories, conditions: other }), 0).nvidiaFy.at(-1)!.usd;
  }
  return { ...caseResult(c.id, r, conditions.aiSpend.values[grid.quarters.length - 1]), lastFyIfStart };
});
const labEndings = labEndingCases({ build, params, asOf, start, theories });
const shareCases = labShareCases({ build, params, asOf, start, theories });
const prices = priceCases({ build, params, asOf, start, theories });
const bans = banCases({ build, params, asOf, start, theories });
const power = powerCases({ build, params, asOf, start, theories });
const { fitMape, holdoutMape, overfitWarning } = JSON.parse(readFileSync('data/build/backtest.json', 'utf8')).calibration as
  { fitMape: number; holdoutMape: number; overfitWarning: boolean };

const latestValue = (id: string) => view.series(id).at(-1)?.value;
const mid = (id: string) => latestValue(id) ?? (((latestValue(`${id}-low`) ?? NaN) + (latestValue(`${id}-high`) ?? NaN)) / 2);
const comparisons: BaselineComparisons = {
  nvidiaRevenueConsensus: [2027, 2028, 2029].flatMap(fy => {
    const usd = latestValue(`consensus-nvda-rev-fy${fy}-yahoo-avg`);
    return usd === undefined ? [] : [{ fy, usd }];
  }),
  capexGuidance: [2026, 2027].flatMap(year => {
    const usd = ['microsoft', 'alphabet', 'amazon', 'meta'].reduce((t, c) => t + mid(`guidance-capex-${c}-cy${year}`), 0);
    return Number.isFinite(usd) ? [{ year, usd }] : [];
  }),
  aiCapexShare: param(params, 'hyperscalerAiCapexShare'),
  capexConsensusGrowth: [2026, 2027, 2028].flatMap(year => {
    const growth = latestValue(`consensus-capex-growth-cy${year}`);
    return growth === undefined ? [] : [{ year, growth }];
  }),
  demandCases,
  labEndings,
  labShareCases: shareCases,
  priceCases: prices,
  banCases: bans,
  powerCases: power,
};
const warnings = [...baselineWarnings(run.events), ...politicsWarnings(run, (build.politics?.rows ?? []).filter(r => r.asKnownAt <= asOf))];
const baseline: EngineBaseline = { ...run, overfitWarning, comparisons, warnings };
writeJson('data/build/engine-baseline.json', baseline);
writeJson('data/build/engine-baseline-rules.json', { ...rulesRun, comparisons: { ...comparisons, demandCases: undefined, labEndings: undefined, labShareCases: undefined, priceCases: undefined, banCases: undefined, powerCases: undefined } });
for (const c of demandCases) console.log(`demand fades ${c.id.padEnd(6)} NVIDIA $B ${c.nvidiaFy.map(y => `FY${y.fy} ${(y.usd / 1e9).toFixed(0)}`).join('  ')}  ${c.defaults.map(d => `${d.entityId} fails ${d.quarter}`).join(', ')}`);
for (const e of power) for (const k of ['low', 'main', 'high', 'none'] as const) console.log(`power, ${e.demand.padEnd(6)} ${k.padEnd(4)} NVIDIA $B ${e[k].map(x => (x / 1e9).toFixed(0)).join('/')}`);
for (const e of bans) console.log(`bans, ${e.demand.padEnd(6)} five-year total $B / most GW held back: ${(['none', 'now', 'spread', 'pause'] as const).map(k => `${k} ${(e[k].totalUsd / 1e9).toFixed(0)} / ${e[k].mostHeldGw.toFixed(0)}`).join('  ')}`);
for (const e of prices) console.log(`prices, ${e.demand.padEnd(6)} last year $B / lowest margin: ${(['fixed', 'used', 'steep'] as const).map(k => `${k} ${(e[k].lastFyUsd / 1e9).toFixed(0)} / ${(e[k].lowestMargin * 100).toFixed(0)}%`).join('  ')}`);
for (const e of shareCases) console.log(`${e.id.padEnd(20)} NVIDIA $B ${e.nvidiaFy.map(y => `FY${y.fy} ${(y.usd / 1e9).toFixed(0)}`).join('  ')}`);
for (const e of labEndings) console.log(`${e.lab} ${e.ending.padEnd(7)} NVIDIA $B ${e.nvidiaFy.map(y => `FY${y.fy} ${(y.usd / 1e9).toFixed(0)}`).join('  ')}`);
for (const w of warnings) console.log(`warning: ${w}`);
console.log(`baseline asOf ${asOf} start ${start}; fit ${fitMape.toFixed(1)}% holdout ${holdoutMape.toFixed(1)}%${overfitWarning ? ' (overfit warning)' : ''}`);

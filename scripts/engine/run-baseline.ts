/**
 * Baseline engine outputs for the site: data/build/engine-baseline.json (one path from the latest build date) and its
 * rules-mode reference. The rolling backtest and its scores (data/build/backtest.json) are written first by Python
 * (`aidm backtest`, Step P); the overfit warning is read from there. Deterministic, so CI can check freshness.
 *
 *   npm run engine:baseline
 */
import { asOfView } from '../../src/engine/asof';
import { loadBuild } from '../../src/engine/node-io';
import { readFileSync } from 'node:fs';
import { latestBuildDate } from '../../src/engine/backtest';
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
};
const warnings = [...baselineWarnings(run.events), ...politicsWarnings(run, (build.politics?.rows ?? []).filter(r => r.asKnownAt <= asOf))];
const baseline: EngineBaseline = { ...run, overfitWarning, comparisons, warnings };
writeJson('data/build/engine-baseline.json', baseline);
writeJson('data/build/engine-baseline-rules.json', { ...rulesRun, comparisons });
for (const w of warnings) console.log(`warning: ${w}`);
console.log(`baseline asOf ${asOf} start ${start}; fit ${fitMape.toFixed(1)}% holdout ${holdoutMape.toFixed(1)}%${overfitWarning ? ' (overfit warning)' : ''}`);

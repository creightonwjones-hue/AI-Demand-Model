/**
 * Step P Task 3: exports the TypeScript estimation code's inputs and outputs as frozen parity fixtures in
 * python/tests/fixtures/, before that code is removed. Python ports must reproduce them (within 1e-9 relative).
 * Fixtures hold inputs as well as outputs, so they keep proving the port when the data or the model change later;
 * the two that run the live engine (calibrate-small, ablate-small) record a fingerprint of the build they ran on.
 *
 *   npx tsx scripts/engine/export-parity.ts
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ablate } from '../../src/engine/ablation';
import { asOfView } from '../../src/engine/asof';
import { asOfFor, ets, latestBuildDate, rollingBacktest } from '../../src/engine/backtest';
import { backtestPaths } from '../../src/engine/backtest-paths';
import { ALL_ORIGINS, calibrateDecisions, decisionFitRows, fitRows, holdoutRows, objective, validationRows } from '../../src/engine/calibrate';
import { buildConditions, type ConditionEstimation } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { addQuarters } from '../../src/data/quarters';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { param } from '../../src/engine/params';
import { realisationFactors } from '../../src/engine/players/deals';
import { fitGovernment, governmentFitInputs, initGovernment } from '../../src/engine/players/government';
import type { Theories } from '../../src/engine/types';

const DIR = 'python/tests/fixtures';
mkdirSync(DIR, { recursive: true });
const write = (f: string, o: unknown) => writeFileSync(`${DIR}/${f}`, JSON.stringify(o) + '\n');

const build = loadBuild();
const params = loadParams();
const shipped = loadTheories();
const grid = makeGrid();
const latest = latestBuildDate(build);
const allOn: Theories = { decisionsMode: 'games', theories: Object.fromEntries(Object.entries(shipped.theories).map(([k, v]) => [k, { ...v, enabled: true }])) };
const rules: Theories = { ...shipped, decisionsMode: 'rules' };
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const fingerprint = createHash('sha256').update(['entities', 'financials', 'series', 'deals', 'sites'].map(f => readFileSync(`data/build/${f}.json`, 'utf8')).join('\n')).digest('hex');
const meta = { exported: new Date().toISOString().slice(0, 10), commit };
const t0 = Date.now();

// 1. Backtest reports (inputs: the engine's paths; outputs: today's scoring), objective and splits, ETS cases.
const report: Record<string, unknown> = {};
const hists = new Map<string, number[]>();
for (const [name, th] of [['rules', rules], ['games', shipped]] as const) {
  const paths = backtestPaths(build, params, ALL_ORIGINS, th);
  const rep = rollingBacktest(build, params, ALL_ORIGINS, th);
  write(`backtest-${name}.json`, { ...meta, origins: ALL_ORIGINS, paths, report: rep });
  for (const o of paths) for (const t of Object.values(o.targets)) hists.set(JSON.stringify(t!.hist), t!.hist);
  report[name] = rep;
}
write('ets.json', { ...meta, h: 8, cases: [...hists.values()].map(hist => ({ hist, out: ets(hist, 8) })) });
const gamesRows = (report.games as ReturnType<typeof rollingBacktest>).rows;
write('objective.json', { ...meta, rows: gamesRows, all: objective(gamesRows), fit: objective(fitRows(gamesRows)),
  holdout: objective(holdoutRows(gamesRows)), decisionFit: objective(decisionFitRows(gamesRows)), validation: objective(validationRows(gamesRows)) });

// 2. Small calibration and ablation (run the live engine: fingerprinted).
const SMALL_ORIGINS = ['2024Q2', '2025Q1', '2025Q3'];
const keys = ['lambdaHyperscaler', 'kalmanQ'];
const cal = calibrateDecisions(build, params, keys, allOn, { points: 3, sweeps: 1, origins: SMALL_ORIGINS });
write('calibrate-small.json', { ...meta, fingerprint, params, keys, points: 3, sweeps: 1, origins: SMALL_ORIGINS, theories: allOn,
  result: { values: Object.fromEntries(keys.map(k => [k, cal.best[k].value])), fitMape: cal.fitMape, holdoutMape: cal.holdoutMape, tried: cal.tried } });
const few: Theories = { decisionsMode: 'games', theories: Object.fromEntries(Object.entries(shipped.theories).map(([k, v]) => [k, { ...v, enabled: ['peckingOrder', 'tobinsQ', 'herding'].includes(k) }])) };
write('ablate-small.json', { ...meta, fingerprint, params, origins: SMALL_ORIGINS, theories: few, rows: ablate(build, params, few, SMALL_ORIGINS) });

// 3. Export-policy fit: every (asOf, start) the pipeline uses × the 8 combinations of the three theories it reads.
const view0 = asOfView(build, latest);
const baselineStart = grid.quarters.find(q => !view0.fact('nvidia', 'revenue', q) && grid.quarters.slice(0, grid.idx(q)).some(p => view0.fact('nvidia', 'revenue', p)))!;
const pairs: [string, string][] = [[latest, baselineStart], ...ALL_ORIGINS.map(o => [asOfFor(o), addQuarters(o, 1)] as [string, string])];
const GOV_THEORIES = ['publicInterest', 'publicChoice', 'pathDependence'];
const combos = [0, 1, 2, 3, 4, 5, 6, 7].map(i => GOV_THEORIES.map((_, j) => ((i >> (2 - j)) & 1) === 1));
const gov = [];
for (const [asOf, start] of pairs) {
  const g = initGovernment(asOfView(build, asOf), grid, start);
  for (const on of combos) {
    const th: Theories = { ...shipped, theories: { ...shipped.theories, ...Object.fromEntries(GOV_THEORIES.map((t, j) => [t, { ...shipped.theories[t], enabled: on[j] }])) } };
    const fit = fitGovernment(g, th, params);
    gov.push({ asOf, start, combo: on.map(Number).join(''), inputs: governmentFitInputs(g, th),
      output: { weights: fit.weights, logLik: fit.logLik, hitRate: fit.hitRate, directionRate: fit.directionRate, moves: fit.moves } });
  }
}
write('government.json', { ...meta, priorSd: param(params, 'govPriorSd'), fits: gov });

// 4. Condition estimates at the latest build date.
const collect: Record<string, ConditionEstimation> = {};
buildConditions(view0, grid, latest, { params, collect });
write('conditions.json', { ...meta, asOf: latest, conditions: collect });

// 5. Realisation rates at four as-of dates (inputs: deal types and realisation points known then).
const games = allOn;
const real = ['2024-06-30', '2025-06-30', '2026-08-14', latest].map(asOf => {
  const v = asOfView(build, asOf);
  const types = [...new Set(v.deals.flatMap(d => d.types))];
  const points = Object.fromEntries([...types, 'equity', 'capacity-guarantee', 'compute-lease', 'chip-purchase', 'loan']
    .map(t => [t, v.series(`realisation-${t}`).map(x => x.value)]));
  return { asOf, dealTypes: types, points, rates: realisationFactors(v, games, params).rates };
});
write('realisation.json', { ...meta, minCases: 3, dates: real });

console.log(`parity fixtures written to ${DIR} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

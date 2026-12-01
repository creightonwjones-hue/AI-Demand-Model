/**
 * Phase 4 calibration, theory ablation and backtest gate (plan Task 15), on a three-way split:
 *   1. coordinate search over the decision parameters (games-mode rolling backtest, target quarters to 2025Q2);
 *   2. ablation: each theory is kept only if switching it off worsens the 2025Q3–Q4 validation error by ≥ 0.5 points;
 *   3. gate: games mode must beat naive, drift and ETS on NVIDIA revenue, Data Center and hyperscaler capex, else the
 *      model stays on the phase 2 rules (config/theories.json decisionsMode).
 * Writes config/engine-params.json, config/theories.json and data/build/ablation.json. Then run `npm run engine:baseline`.
 *
 *   npm run engine:ablate
 */
import { ablate, backtestGate } from '../../src/engine/ablation';
import { rollingBacktest } from '../../src/engine/backtest';
import { ALL_ORIGINS, calibrateDecisions, fitRows, holdoutRows, objective } from '../../src/engine/calibrate';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import type { Theories } from '../../src/engine/types';
import { writeJson } from './json';

export const DECISION_KEYS = [
  'lambdaHyperscaler', 'behindPenalty', 'leverageCost', 'qWeight', 'empireWeight', 'customChipCostRatio', 'switchingCost',
  'lambdaDebtCloud', 'collateralHaircut', 'ocfMultiple', 'demandGrowthSpread', 'reputationCost', 'distressFundingCost',
  'betaQuality', 'scarcityPremium', 'relationshipWeight', 'investmentLeverage', 'capacityCostPerUnit', 'overcapacityCost',
  'kalmanQ', 'kalmanR', 'entryCost',
];
const today = new Date().toISOString().slice(0, 10);
const LABEL = `calibrated ${today}, games-mode fit 2023Q1–2025Q2`;

const build = loadBuild();
const params = loadParams();
const base = loadTheories();
const allOn: Theories = { decisionsMode: 'games', theories: Object.fromEntries(Object.entries(base.theories).map(([k, v]) => [k, { ...v, enabled: true }])) };
const t0 = Date.now();

const rulesReport = rollingBacktest(build, params, ALL_ORIGINS, { ...allOn, decisionsMode: 'rules' });
const before = rollingBacktest(build, params, ALL_ORIGINS, allOn);
console.log(`rules: fit ${objective(fitRows(rulesReport.rows)).toFixed(1)}% holdout ${objective(holdoutRows(rulesReport.rows)).toFixed(1)}%`);
console.log(`games before calibration: fit ${objective(fitRows(before.rows)).toFixed(1)}% holdout ${objective(holdoutRows(before.rows)).toFixed(1)}%`);

const cal = calibrateDecisions(build, params, DECISION_KEYS, allOn, { points: 5, sweeps: 2 });
const changed: Record<string, [number, number]> = {};
for (const k of DECISION_KEYS) {
  if (cal.best[k].value !== params[k].value) changed[k] = [params[k].value, cal.best[k].value];
  cal.best[k] = { ...cal.best[k], source: cal.best[k].value !== params[k].value ? `${LABEL} (was ${params[k].value}; prior: ${params[k].source})` : params[k].source };
}
console.log(`calibrated (${cal.tried} runs): fit ${cal.fitMape.toFixed(1)}% holdout ${cal.holdoutMape.toFixed(1)}%`, changed);

const rows = ablate(build, cal.best, allOn);
const kept: Theories = { decisionsMode: 'games', theories: Object.fromEntries(Object.entries(allOn.theories).map(([k, v]) => [k, { ...v, enabled: rows.find(r => r.theory === k)!.kept }])) };
for (const r of rows) console.log(`${r.theory.padEnd(26)} with ${r.validationWith.toFixed(2)} without ${r.validationWithout.toFixed(2)} ${r.kept ? 'KEPT' : 'off'}`);

const gamesReport = rollingBacktest(build, cal.best, ALL_ORIGINS, kept);
const gate = backtestGate(gamesReport.summary);
const decisionsMode = gate.pass ? 'games' : 'rules';
console.log(`gate ${gate.pass ? 'PASSED' : `FAILED on ${gate.failing.join(', ')}`} → decisionsMode ${decisionsMode} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

writeJson('config/engine-params.json', cal.best);
writeJson('config/theories.json', { ...kept, decisionsMode });
writeJson('data/build/ablation.json', {
  computed: today,
  calibration: { keys: DECISION_KEYS, changed, tried: cal.tried, fitMape: cal.fitMape, holdoutMape: cal.holdoutMape, split: 'fit ≤2025Q2, validation 2025Q3–Q4, test 2026' },
  ablation: rows,
  gate: { ...gate, decisionsMode, games: gamesReport.summary, rules: rulesReport.summary,
    gamesHoldoutMape: objective(holdoutRows(gamesReport.rows)), rulesHoldoutMape: objective(holdoutRows(rulesReport.rows)) },
});

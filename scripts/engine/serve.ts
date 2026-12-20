/**
 * The engine on request (Step P): Python (python/aidm/engine.py) starts this once and sends one JSON request per line
 * on stdin; each reply is one JSON line on stdout: {id, ok: true, result} or {id, ok: false, error}. Anything the engine
 * logs goes to stderr, so stdout carries replies only.
 *
 *   npx tsx scripts/engine/serve.ts
 */
import { createInterface } from 'node:readline';
import { addQuarters } from '../../src/data/quarters';
import { asOfView } from '../../src/engine/asof';
import { asOfFor, backtestPaths, latestBuildDate } from '../../src/engine/backtest-paths';
import { buildConditions, type ConditionEstimation } from '../../src/engine/conditions';
import { makeGrid } from '../../src/engine/grid';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { governmentFitInputs, initGovernment } from '../../src/engine/players/government';
import { HYPERSCALERS } from '../../src/engine/players/hyperscalers';
import { runOnePath } from '../../src/engine/run';
import type { EngineParams, Theories } from '../../src/engine/types';

// Replies own stdout: route every console method that writes to stdout to stderr instead.
const toErr = (...a: unknown[]) => console.error(...a);
console.log = toErr; console.info = toErr; console.debug = toErr;

const build = loadBuild();
const baseParams = loadParams();
const shipped = loadTheories();
const grid = makeGrid();
const GOV_THEORIES = ['publicInterest', 'publicChoice', 'pathDependence'];
/** Shipped theories with the three the export-policy fit reads set by `combo` (e.g. "101"). */
const comboTheories = (combo: string): Theories => ({ ...shipped, theories: { ...shipped.theories,
  ...Object.fromEntries(GOV_THEORIES.map((t, j) => [t, { ...shipped.theories[t], enabled: combo[j] === '1' }])) } });

/** Parameter overrides {key: value}, checked like the params file: known key, finite, within min/max. */
function withOverrides(over: Record<string, number> | undefined): EngineParams {
  if (!over) return baseParams;
  const p: EngineParams = { ...baseParams };
  for (const [k, v] of Object.entries(over)) {
    if (!Object.hasOwn(baseParams, k)) throw new Error(`unknown param: ${k}`);
    const { min, max } = baseParams[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`param ${k}: not a finite number: ${v}`);
    if ((min !== undefined && v < min) || (max !== undefined && v > max)) throw new Error(`param ${k}: ${v} outside [${min}, ${max}]`);
    p[k] = { ...baseParams[k], value: v };
  }
  return p;
}

type Req = { id: number; op: string; [k: string]: unknown };
const ops: Record<string, (r: Req) => unknown> = {
  ping: r => { if (r.noise) console.log('noise from the engine'); return { pong: true }; },
  /** The (asOf, start) pairs the pipeline runs: the baseline and each backtest origin. */
  pipeline_keys: r => {
    const latest = latestBuildDate(build);
    const view = asOfView(build, latest);
    const baselineStart = grid.quarters.find((q, i) => !view.fact('nvidia', 'revenue', q) && grid.quarters.slice(0, i).some(p => view.fact('nvidia', 'revenue', p)))!;
    return { latest, baselineStart, pairs: (r.origins as string[]).map(o => [asOfFor(o), addQuarters(o, 1)]) };
  },
  government_rows: r => governmentFitInputs(initGovernment(asOfView(build, r.asOf as string), grid, r.start as string), comboTheories(r.combo as string)),
  condition_inputs: r => {
    const collect: Record<string, ConditionEstimation> = {};
    buildConditions(asOfView(build, r.asOf as string), grid, r.asOf as string, { params: baseParams, collect });
    return collect;
  },
  /** Restraint design §6: the four hyperscalers' combined capex over 16 quarters with every warning sign at bust level
   *  for the first `episode_quarters` (all 16 when absent), then following the model. */
  bust_path: r => {
    const asOf = r.asOf as string, start = r.start as string;
    const run = runOnePath({ build, params: withOverrides(r.params_override as Record<string, number> | undefined), asOf, start, end: addQuarters(start, 15), theories: (r.theories as Theories | undefined) ?? shipped,
      scenario: { signalFloor: { value: 1, ...(r.episode_quarters ? { until: addQuarters(start, (r.episode_quarters as number) - 1) } : {}) } } });
    const quarters = Array.from({ length: 16 }, (_, k) => addQuarters(start, k));
    const capex = quarters.map(q => HYPERSCALERS.reduce((t, id) => t + (run.entities[id]?.find(e => e.quarter === q)?.capex ?? 0), 0));
    return { quarters, capex };
  },
  backtest_paths: r => backtestPaths(build, withOverrides(r.params_override as Record<string, number> | undefined),
    r.origins as string[], r.theories as Theories | undefined),
};

const write = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let req: Req;
  try { req = JSON.parse(line); } catch (e) { write({ id: null, ok: false, error: `bad request: ${(e as Error).message}` }); return; }
  try {
    const fn = ops[req.op];
    if (!fn) throw new Error(`unknown op: ${req.op}`);
    write({ id: req.id, ok: true, result: fn(req) });
  } catch (e) {
    write({ id: req.id, ok: false, error: (e as Error).message });
  }
});
write({ id: 0, ok: true, result: { ready: true } });

/**
 * The engine on request (Step P): Python (python/aidm/engine.py) starts this once and sends one JSON request per line
 * on stdin; each reply is one JSON line on stdout: {id, ok: true, result} or {id, ok: false, error}. Anything the engine
 * logs goes to stderr, so stdout carries replies only.
 *
 *   npx tsx scripts/engine/serve.ts
 */
import { createInterface } from 'node:readline';
import { backtestPaths } from '../../src/engine/backtest-paths';
import { loadBuild, loadParams } from '../../src/engine/node-io';
import type { EngineParams, Theories } from '../../src/engine/types';

// Replies own stdout: route every console method that writes to stdout to stderr instead.
const toErr = (...a: unknown[]) => console.error(...a);
console.log = toErr; console.info = toErr; console.debug = toErr;

const build = loadBuild();
const baseParams = loadParams();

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

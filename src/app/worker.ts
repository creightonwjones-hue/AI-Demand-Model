// Engine worker: builds the data-default conditions once, then runs one path per request with the user's overrides.
import bundle from 'virtual:engine-input';
import { asOfView } from '../engine/asof';
import { buildConditions, withUserPath } from '../engine/conditions';
import { makeGrid } from '../engine/grid';
import { runOnePath } from '../engine/run';
import type { ConditionId, Conditions } from '../engine/types';
import type { RunReply, RunRequest } from './run-client';
import { LOCKED_CONDITIONS } from './url-state';

const grid = makeGrid();
const base = buildConditions(asOfView(bundle.build, bundle.asOf), grid, bundle.asOf, { specs: bundle.specs, params: bundle.params });

export function runRequest(req: RunRequest): RunReply {
  let conditions: Conditions = base;
  // Locked conditions are model outputs: ignored even if a request carries them (url-state drops them too).
  for (const [id, values] of Object.entries(req.overrides)) if (!LOCKED_CONDITIONS.has(id)) conditions = withUserPath(conditions, id as ConditionId, values!, grid);
  const run = runOnePath({ build: bundle.build, params: bundle.params, asOf: bundle.asOf, start: bundle.start, conditions, theories: bundle.theories });
  return { id: req.id, run, conditions, base };
}

// The grid carries a function (idx), which cannot cross to the page; the page rebuilds it (run-client.ts).
self.onmessage = (e: MessageEvent<RunRequest>) => {
  try {
    const reply = runRequest(e.data);
    self.postMessage({ ...reply, run: { ...reply.run, grid: undefined } });
  } catch (err) {
    self.postMessage({ id: e.data.id, error: (err as Error).message || 'the model could not run' });
  }
};

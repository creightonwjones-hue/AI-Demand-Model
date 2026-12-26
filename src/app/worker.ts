// Engine worker: builds the data-default conditions once per demand case, then runs one path per request with the user's overrides.
import bundle from 'virtual:engine-input';
import { asOfView } from '../engine/asof';
import { buildConditions, withUserPath } from '../engine/conditions';
import { caseParams, DEFAULT_CASE, type DemandCaseId } from '../engine/demand-cases';
import { makeGrid } from '../engine/grid';
import { runOnePath } from '../engine/run';
import type { ConditionId, Conditions, EngineParams } from '../engine/types';
import type { RunReply, RunRequest } from './run-client';
import { LOCKED_CONDITIONS } from './url-state';

const grid = makeGrid();
const setups = new Map<DemandCaseId, { params: EngineParams; base: Conditions }>();
function setup(id: DemandCaseId) {
  let s = setups.get(id);
  if (!s) {
    const params = caseParams(bundle.params, id);
    s = { params, base: buildConditions(asOfView(bundle.build, bundle.asOf), grid, bundle.asOf, { specs: bundle.specs, params }) };
    setups.set(id, s);
  }
  return s;
}

export function runRequest(req: RunRequest): RunReply {
  const { params, base } = setup(req.demandCase ?? DEFAULT_CASE);
  let conditions: Conditions = base;
  // Locked conditions are model outputs: ignored even if a request carries them (url-state drops them too).
  for (const [id, values] of Object.entries(req.overrides)) if (!LOCKED_CONDITIONS.has(id)) conditions = withUserPath(conditions, id as ConditionId, values!, grid);
  const run = runOnePath({ build: bundle.build, params, asOf: bundle.asOf, start: bundle.start, conditions, theories: bundle.theories });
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

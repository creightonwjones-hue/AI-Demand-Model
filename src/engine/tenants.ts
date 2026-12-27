// A cloud that loses its biggest customer cuts back (owner decision 2026-12-27). Games mode with theory `tenantLoss` only.
//
// Every big buyer's plans followed all labs' demand together, so Microsoft did not notice losing the customer behind 45% of its signed
// backlog. Here a cloud's need for new capacity falls by the failed lab's share of its backlog (series `backlog-share-<cloud>-<lab>`)
// times what that lab no longer uses. The idle capacity is let to others over the time a data centre takes to build, the pace at which
// the model closes every other capacity gap. The fall in total demand is already in the cloud's plan, so only the excess counts.
import type { AsOfData } from './asof';
import { theoryOn } from './decisions';
import type { EngineState } from './init';
import { fateOf, movedToBuyer } from './lab-endings';
import { param } from './params';
import type { EngineParams } from './types';

const tenantKey = (cloud: string, lab: string) => `tenant:${cloud}:${lab}`;
const CLOUDS_WITH_LABS = ['microsoft', 'alphabet', 'amazon', 'meta', 'oracle', 'coreweave', 'nebius', 'lambda'], TENANTS = ['openai', 'anthropic'];

/** Latest known share of each cloud's backlog owed by each lab, as `tenant:<cloud>:<lab>` memory entries. */
export function tenantShares(data: Pick<AsOfData, 'series'>): Record<string, number> {
  return Object.fromEntries(CLOUDS_WITH_LABS.flatMap(cloud => TENANTS.flatMap(lab => {
    const v = data.series(`backlog-share-${cloud}-${lab}`).at(-1)?.value;
    return v === undefined ? [] : [[tenantKey(cloud, lab), v]];
  })));
}

/** Share of its need for new capacity a cloud keeps after labs have failed: 1 when none has, or none of its customers has. */
export function tenantFactor(s: EngineState, cloud: string, p: EngineParams): number {
  if (!s.theories || theoryOn(s.theories, 'tenantLoss') !== 1) return 1;
  let lost = 0;
  for (const lab of Object.keys(s.labFates ?? {})) {
    const share = s.memory[tenantKey(cloud, lab)] ?? 0, f = fateOf(s, lab)!, served = s.memory[`fate:served:${lab}`];
    if (!(share > 0) || served === undefined) continue;
    const moved = movedToBuyer(s, lab, p);
    if (moved?.buyer === cloud) continue; // the buyer takes the lab's work in
    lost += share * (1 - served * (1 - (moved?.share ?? 0))) * Math.max(0, 1 - (s.q - f.q) / param(p, 'buildingLeadQuarters'));
  }
  return lost > 0 ? Math.min(1, (1 - Math.min(1, lost)) / Math.max(s.memory['fate:market'] ?? 1, 1e-9)) : 1;
}

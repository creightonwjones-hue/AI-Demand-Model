// The decision step (spec §8.4): each quarter, before the layers run, every strategic player chooses from its menu by
// a small solved game and writes its choice into EngineState.plan. Players see conditions only up to the current
// quarter (conditionsAt). Order is fixed: government, suppliers, NVIDIA pricing/allocation, hyperscalers, debt-funded
// clouds, labs & VCs, deals.
import { conditionsAt } from './decisions';
import type { EngineState } from './init';
import { decideDebtClouds } from './players/debt-clouds';
import { decideHyperscalers } from './players/hyperscalers';
import { decideLabCompetition } from './players/lab-competition';
import { decideLabs } from './players/labs';
import { decideDeals } from './players/deals';
import { decideGovernment } from './players/government';
import { decideNvidia } from './players/nvidia';
import { decidePower } from './players/power';
import { decideSuppliers } from './players/suppliers';
import { decideStates } from './politics/states';
import { decideCongress } from './politics/congress';
import { decideVCs } from './players/vcs';
import type { Conditions, DecisionRecord, EngineParams, Theories } from './types';

export type Player = (s: EngineState, c: Conditions, p: EngineParams, th: Theories) => DecisionRecord[];

/** Player modules in decision order (filled in as each player type is built). */
// VCs decide before the labs so a lab knows whether its round closed.
// Congress and then the data-centre states decide after the export-control government and before the hyperscalers (politics design 2026-12-19).
export const PLAYERS: Player[] = [decideGovernment, decideCongress, decideStates, decideSuppliers, decideNvidia, decideHyperscalers, decideDebtClouds, decidePower, decideVCs, decideLabs, decideLabCompetition, decideDeals];

export function decide(s: EngineState, c: Conditions, p: EngineParams, th: Theories): DecisionRecord[] {
  if (th.decisionsMode !== 'games') return [];
  const seen = conditionsAt(c, s.q);
  return PLAYERS.flatMap(player => player(s, seen, p, th));
}

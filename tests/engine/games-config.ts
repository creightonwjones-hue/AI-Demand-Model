// Unit tests exercise each mechanism with every theory switched on; the shipped config/theories.json keeps only the
// theories that survived ablation (phase 4 Task 15).
import { loadTheories } from '../../src/engine/node-io';
import type { Theories } from '../../src/engine/types';

export function allTheoriesOn(): Theories {
  const t = loadTheories();
  return { decisionsMode: 'games', theories: Object.fromEntries(Object.entries(t.theories).map(([k, v]) => [k, { ...v, enabled: true }])) };
}

// Local bans, cancellations and pauses hold back data-centre power, and with it chip sales (owner decision 2026-12-27).
// Games mode with theory `localBans` only.
//
// Before this, blocked projects changed only which site a cloud used; the power limit on chip sales (layers/chips.ts) followed one
// published world forecast that no ban could touch. Here the US part of each quarter's new power is hit by:
//   - cancellations (Data Center Watch, blocked half): the project starts again elsewhere and arrives `restartQuarters` later, but only `cancelledReturnShare`
//     of them do so and the rest are lost;
//   - delays (the other half): it arrives `delayQuarters` later;
//   - local moratoria (BloombergNEF: share of the US pipeline inside them): it arrives once the ban has run out;
//   - state pauses: projects move to another state and start again; a national pause: nothing is connected while it lasts.
// Projects due within a year are already being built and escape moratoria and state pauses. A project that starts again faces the same risks again.
// The published forecast may already allow for some opposition, which would make this count part of it twice.
import { addQuarters } from '../../data/quarters';
import type { QuarterKey } from '../../data/schema';
import { theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import type { Conditions, EngineParams } from '../types';

const BEING_BUILT = 4;
const idx = (q: QuarterKey) => Number(q.slice(0, 4)) * 4 + Number(q[5]) - 1;

/** Work out which of this quarter's new US power is held back. Call once a quarter, before chips are sold. */
export function stepHeldPower(s: EngineState, c: Conditions, p: EngineParams, nationalPause = false): void {
  const pol = s.politics;
  if (!pol || !s.theories || theoryOn(s.theories, 'localBans') !== 1 || s.q < 1) return;
  const q = s.grid.quarters[s.q];
  const held = (pol.held ??= { from: s.q, late: {}, lost: 0, gw: 0 });
  const due = param(p, 'usShareOfNewPower') * Math.max(0, c.powerGw.values[s.q] - c.powerGw.values[s.q - 1]) + (held.late[q] ?? 0);
  delete held.late[q];
  const lose = (gw: number) => { held.lost += gw; };
  const later = (gw: number, quarters: number) => { if (gw > 0) { const t = addQuarters(q, Math.max(1, Math.round(quarters))); held.late[t] = (held.late[t] ?? 0) + gw; } };
  if (nationalPause || pol.federal.policy === 'pause') later(due, 1);
  else {
    const known = s.q - held.from, lead = param(p, 'defaultConnectionDelayQuarters'), exposed = Math.min(lead, known), { blockPerQuarter: b, delayPerQuarter: d, delayQuarters } = pol.localRisk;
    let left = due;
    const hit = (share: number, quarters: number) => { const gw = left * Math.min(1, Math.max(0, share)); left -= gw; later(gw, quarters); };
    const restart = param(p, 'restartQuarters'), back = param(p, 'cancelledReturnShare');
    const cancelled = left * (1 - (1 - Math.min(1, b)) ** exposed);
    left -= cancelled;
    lose(cancelled * (1 - back));
    later(cancelled * back, restart);
    hit(1 - (1 - Math.min(1, d)) ** exposed, delayQuarters);
    if (known >= BEING_BUILT) {
      hit(Object.entries(pol.states).reduce((t, [st, x]) => t + (x.policy === 'pause' ? pol.loadShare[st] ?? 0 : 0), 0), restart);
      hit((pol.moratoriaShare ?? 0) * param(p, 'moratoriaSpread'), param(p, 'moratoriaQuarters'));
    }
  }
  held.gw = Object.entries(held.late).reduce((t, [t2, gw]) => t + (idx(t2 as QuarterKey) > idx(q) ? gw : 0), held.lost);
}

/** World data-centre power available this quarter after what opposition holds back, GW. */
export const powerAfterBans = (s: EngineState, gw: number): number => Math.max(0, gw - (s.politics?.held?.gw ?? 0));

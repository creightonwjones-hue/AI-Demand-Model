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
// A project under construction (`constructionQuarters` before it is due) escapes all of these except a national pause; the published forecasts
// track those projects one by one, so hitting them here would count the same cancellations twice. A project that starts again faces the same
// risks again. Beyond that horizon the forecasts may still allow for some opposition, so part of it can be counted twice.
import { addQuarters } from '../../data/quarters';
import type { QuarterKey } from '../../data/schema';
import { theoryOn } from '../decisions';
import type { EngineState } from '../init';
import { param } from '../params';
import { kwAt } from '../supply-path';
import type { Conditions, EngineParams } from '../types';

const KW_PER_GW = 1e6;

/** Whether a forecast of what gets built covers grid quarter i. */
export const buildKnown = (c: Conditions, i: number): boolean => c.powerGw.buildForecast !== undefined && i >= c.powerGw.buildForecast.from;

/**
 * World data-centre power that limits the chips sold in grid quarter i, GW. A chip runs `gpuLeadQuarters` after it is sold, so what counts is
 * the power ready by then; past the end of the grid the last quarter's pace holds. Older editions (electricity forecasts) count at the
 * quarter itself, as before.
 */
export function powerForSales(c: Conditions, p: EngineParams, i: number): number {
  const v = c.powerGw.values, last = v.length - 1;
  if (!buildKnown(c, i + 1)) return v[i]; // the quarter before the first is needed to measure its growth
  const at = i + Math.round(param(p, 'gpuLeadQuarters'));
  return at <= last ? v[at] : v[last] + (at - last) * (v[last] - v[last - 1]);
}

const idx = (q: QuarterKey) => Number(q.slice(0, 4)) * 4 + Number(q[5]) - 1;

/** Work out which of this quarter's new US power is held back. Call once a quarter, before chips are sold. */
export function stepHeldPower(s: EngineState, c: Conditions, p: EngineParams, nationalPause = false): void {
  const pol = s.politics;
  if (!pol || !s.theories || theoryOn(s.theories, 'localBans') !== 1 || s.q < 1) return;
  const q = s.grid.quarters[s.q];
  const held = (pol.held ??= { from: s.q, late: {}, lost: 0, gw: 0 });
  const due = param(p, 'usShareOfNewPower') * Math.max(0, powerForSales(c, p, s.q) - powerForSales(c, p, s.q - 1)) + (held.late[q] ?? 0);
  delete held.late[q];
  const lose = (gw: number) => { held.lost += gw; };
  const later = (gw: number, quarters: number) => { if (gw > 0) { const t = addQuarters(q, Math.max(1, Math.round(quarters))); held.late[t] = (held.late[t] ?? 0) + gw; } };
  if (nationalPause || pol.federal.policy === 'pause') later(due, 1);
  else {
    // Quarters from the forecast start to when this power is due, and how many of them came before building began.
    const known = s.q - held.from + (buildKnown(c, s.q) ? Math.round(param(p, 'gpuLeadQuarters')) : 0), lead = param(p, 'defaultConnectionDelayQuarters'), planned = Math.max(0, known - param(p, 'constructionQuarters')), exposed = Math.min(lead, planned), { blockPerQuarter: b, delayPerQuarter: d, delayQuarters } = pol.localRisk;
    let left = due;
    const hit = (share: number, quarters: number) => { const gw = left * Math.min(1, Math.max(0, share)); left -= gw; later(gw, quarters); };
    const restart = param(p, 'restartQuarters'), back = param(p, 'cancelledReturnShare');
    const cancelled = left * (1 - (1 - Math.min(1, b)) ** exposed);
    left -= cancelled;
    lose(cancelled * (1 - back));
    later(cancelled * back, restart);
    hit(1 - (1 - Math.min(1, d)) ** exposed, delayQuarters);
    if (planned > 0) {
      hit(Object.entries(pol.states).reduce((t, [st, x]) => t + (x.policy === 'pause' ? pol.loadShare[st] ?? 0 : 0), 0), restart);
      hit((pol.moratoriaShare ?? 0) * param(p, 'moratoriaSpread'), param(p, 'moratoriaQuarters'));
    }
  }
  held.gw = Object.entries(held.late).reduce((t, [t2, gw]) => t + (idx(t2 as QuarterKey) > idx(q) ? gw : 0), held.lost);
}

/** World data-centre power available this quarter after what opposition holds back, GW. */
export const powerAfterBans = (s: EngineState, gw: number): number => Math.max(0, gw - (s.politics?.held?.gw ?? 0));

/**
 * Chips the power limit leaves room for this quarter, games mode with a build forecast (owner decision 2026-12-27). The chips already sold
 * when the forecast starts have power; every quarter after that AI gets `aiShareOfNewPower` of the new data-centre power that
 * opposition does not hold back, and what retired chips free up. Before, AI could use every data centre in the world.
 * The start is supported by Epoch AI: chips sold by 2025Q4 need 32 GW, and 22 GW of new AI power by 2027Q2 covers the 22 GW sold since.
 */
export function aiPowerRoom(s: EngineState, c: Conditions, p: EngineParams): number {
  const lf = param(p, 'powerLoadFactor'), m = s.memory;
  const gw = (units: number, q: QuarterKey) => (units * kwAt(p, q)) / (KW_PER_GW * lf);
  const used = s.market.installedGpus.reduce((t, v) => t + gw(v.units, v.soldIn ?? v.quarter), 0)
    + s.pipeline.filter(x => x.kind === 'gpus').reduce((t, x) => t + gw(x.units, x.soldIn ?? x.arrives), 0);
  m['power:aiOpen'] ??= used;
  m['power:worldOpen'] ??= powerForSales(c, p, s.q - 1);
  const ready = m['power:aiOpen'] + param(p, 'aiShareOfNewPower') * (powerForSales(c, p, s.q) - m['power:worldOpen'] - (s.politics?.held?.gw ?? 0));
  return Math.max(0, ready - used) / gw(1, s.grid.quarters[s.q]);
}

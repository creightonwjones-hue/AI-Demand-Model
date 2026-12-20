// Checks on a run's data-centre politics (politics design 2026-12-19 §6): warnings that the settings look degenerate,
// written to engine-baseline.json beside the restraint warnings.
import type { PoliticsRow, QuarterKey } from '../../data/schema';
import type { RunResult } from '../types';

const SEAT_WINDOW = 2;
const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;
const qn = (q: string) => Number(q.slice(0, 4)) * 4 + Number(q[5]) - 1;

/** For each state with a restrict pledge (position > 0), the quarter the governor who made it is seated. */
export function pledgeSeating(rows: readonly PoliticsRow[]): Record<string, QuarterKey> {
  const out: Record<string, QuarterKey> = {};
  for (const p of rows) {
    if (p.kind !== 'position' || Number(p.value) <= 0) continue;
    const seat = rows.filter(r => r.jurisdiction === p.jurisdiction && r.kind === 'control' && r.detail.startsWith('governor') && r.date >= p.date)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (seat) out[p.jurisdiction] = dateQuarter(seat.date);
  }
  return out;
}

/** "No state ever changes policy" and "every pledge state pauses within 2 quarters of seating": both signs of degenerate
 *  settings. None for a run without politics. */
export function politicsWarnings(run: RunResult, rows: readonly PoliticsRow[]): string[] {
  if (!run.politics?.length) return [];
  const out: string[] = [];
  if (!run.events.some(e => e.kind === 'policy-change' && e.entityId.startsWith('state-'))) out.push('no state ever changes its data-centre policy');
  const seat = pledgeSeating(rows);
  const pledged = Object.keys(seat).filter(st => run.politics!.some(q => st in q.states)).sort();
  const fast = pledged.filter(st => run.politics!.some(q => q.states[st]?.policy === 'pause' && qn(q.quarter) - qn(seat[st]) <= SEAT_WINDOW && q.quarter >= seat[st]));
  if (pledged.length && fast.length === pledged.length) out.push(`every state with a restrict pledge pauses within ${SEAT_WINDOW} quarters of seating (${pledged.join(', ')})`);
  return out;
}

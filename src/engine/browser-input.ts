// What the browser engine is fed: the committed build with old series points dropped (the grid starts in 2022, and
// conditions use at most a year of history before it), so the page does not ship decades of daily rates.
import type { BuildData } from './asof';
import type { QuarterKey } from '../data/schema';
import { asOfView } from './asof';
import { latestBuildDate } from './backtest';
import type { ConditionSpecs } from './conditions';
import { makeGrid } from './grid';
import type { BaselineComparisons, EngineParams, Theories } from './types';

export function trimBuild(b: BuildData, from = '2021-01-01'): BuildData {
  return { ...b, series: b.series.map(s => ({ ...s, points: s.points.filter(p => p.date >= from) })) };
}


/** Everything the page's engine worker needs, served by the `virtual:engine-input` module. */
export interface EngineInputBundle {
  build: BuildData;
  params: EngineParams;
  specs: ConditionSpecs;
  /** Latest date anything in the build became public. */
  asOf: string;
  /** First quarter without reported NVIDIA revenue (the first simulated quarter). */
  start: QuarterKey;
  comparisons: BaselineComparisons;
  theories: Theories;
}

export function makeBundle(full: BuildData, params: EngineParams, specs: ConditionSpecs, comparisons: BaselineComparisons, theories: Theories): EngineInputBundle {
  const asOf = latestBuildDate(full);
  const view = asOfView(full, asOf);
  const grid = makeGrid();
  const start = grid.quarters.find((q, i) => !view.fact('nvidia', 'revenue', q) && grid.quarters.slice(0, i).some(p => view.fact('nvidia', 'revenue', p)))!;
  // Estimates for this as-of date and start only (the page runs no other), all 8 export-policy combinations.
  const e = full.estimates;
  const estimates = e && { realisation: e.realisation.filter(x => x.from <= asOf).slice(-1), conditions: { [asOf]: e.conditions[asOf] ?? {} },
    government: Object.fromEntries(Object.entries(e.government).filter(([k]) => k.startsWith(`${asOf}|${start}|`))),
    demand: { [asOf]: e.demand[asOf] ?? {} }, investor: { [asOf]: e.investor[asOf] ?? {} }, busts: e.busts,
    politics: e.politics[asOf] ? { [asOf]: e.politics[asOf] } : {} };
  return { build: { ...trimBuild(full), ...(estimates ? { estimates } : {}) }, params, specs, asOf, start, comparisons, theories };
}

/** The small part of the bundle the page itself needs (the worker gets the rest): served by `virtual:engine-meta`. */
export type EngineMeta = Pick<EngineInputBundle, 'asOf' | 'start' | 'comparisons'> & Pick<BuildData, 'entities' | 'deals'>
  & { conditionNames: Partial<Record<string, string>>; decisionsMode: Theories['decisionsMode'];
    /** Party control in force at the as-of date's latest record per seat (held after future elections; politics design §9). */
    heldControl?: HeldControl[] };
export interface HeldControl { jurisdiction: string; seat: string; value: string; detail: string; sourceUrl: string; sourceTitle: string }

/** The latest control row per jurisdiction and seat known at asOf: what the model holds after future elections. */
export function heldControl(b: BuildData, asOf: string): HeldControl[] {
  const best = new Map<string, HeldControl & { date: string }>();
  for (const r of b.politics?.rows ?? []) {
    if (r.kind !== 'control' || r.asKnownAt > asOf) continue;
    const seat = r.detail.split(' ')[0], k = `${r.jurisdiction}|${seat}`, prev = best.get(k);
    if (!prev || r.date >= prev.date) best.set(k, { jurisdiction: r.jurisdiction, seat, value: r.value, detail: r.detail, sourceUrl: r.sourceUrl, sourceTitle: r.sourceTitle, date: r.date });
  }
  return [...best.values()].sort((x, y) => (x.jurisdiction === 'us' ? -1 : y.jurisdiction === 'us' ? 1 : x.jurisdiction.localeCompare(y.jurisdiction)) || x.seat.localeCompare(y.seat))
    .map(({ date: _d, ...h }) => h);
}
export const metaOf = (b: EngineInputBundle): EngineMeta =>
  ({ asOf: b.asOf, start: b.start, comparisons: b.comparisons, entities: b.build.entities, deals: b.build.deals,
    conditionNames: Object.fromEntries(Object.entries(b.specs).map(([id, s]) => [id, s.name])), decisionsMode: b.theories.decisionsMode,
    heldControl: heldControl(b.build, b.asOf) });

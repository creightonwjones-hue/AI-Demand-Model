// The engine's ONLY gateway to data/build/*.json. A view at date D exposes only what was publicly known on D:
// facts and series points with asKnownAt <= D, deals with announced <= D, and status entries with asKnownAt <= D.
import { z } from 'zod';
import {
  DealSchema, EntitySchema, FinancialFactSchema, PoliticsBuildSchema, SeriesSchema, SiteRowSchema,
  type Deal, type DealStatus, type Entity, type FinancialFact, type Metric, type PoliticsBuild, type PoliticsRow, type QuarterKey, type Series, type SeriesPoint, type SiteRow,
} from '../data/schema';
import { EstimatesSchema, type Estimates } from './estimates';

export interface BuildData { entities: Entity[]; facts: FinancialFact[]; series: Series[]; deals: Deal[]; /** Data-centre site versions (Step A); absent in older fixtures. */ sites?: SiteRow[];
  /** Estimates precomputed by Python (Step P, data/build/estimates.json); absent before the first `aidm estimates`. */ estimates?: Estimates;
  /** Political rows and model states (politics design 2026-12-19); absent in older fixtures. */ politics?: PoliticsBuild }

/** `termsHidden`: terms were not yet public at asOf, so `terms` is reduced to unknowns (no look-ahead). */
export type DealView = Deal & { statusAsOf: DealStatus; termsHidden?: true; /** Created by the model in a forecast quarter (players/deals.ts). */ modelCreated?: true };

export interface AsOfData {
  asOf: string;
  entities: readonly Entity[];
  fact(entityId: string, metric: Metric, quarter: QuarterKey, segment?: string): FinancialFact | undefined;
  /** Points of the series known by asOf; [] for an unknown series id. */
  series(id: string): readonly SeriesPoint[];
  deals: readonly DealView[];
  /** One row per data-centre site: its latest version known by asOf. */
  sites: readonly SiteRow[];
  /** Estimates precomputed by Python (estimates.ts looks them up). */
  estimates?: Estimates;
  /** Political rows known by asOf and the model's states (empty when the build has none). */
  politics: { rows: readonly PoliticsRow[]; states: readonly string[] };
}

function validated<T>(file: string, raw: unknown, schema: z.ZodType<T>): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(`${file}: schema validation failed: ${r.error.message}`);
  return r.data;
}

/** Validate the build files (already parsed JSON) into BuildData. Reading them is node-io's job. */
export type BuildFile = 'entities' | 'financials' | 'series' | 'deals' | 'sites' | 'estimates' | 'politics';
export const BUILD_FILES: readonly BuildFile[] = ['entities', 'financials', 'series', 'deals', 'sites', 'estimates', 'politics'];

/** Parse the build files in order; `read` returns a file's parsed JSON, so a reader can fail per file. */
export function parseBuild(read: (file: BuildFile) => unknown): BuildData {
  return {
    entities: validated('entities.json', read('entities'), z.array(EntitySchema)),
    facts: validated('financials.json', read('financials'), z.array(FinancialFactSchema)),
    series: validated('series.json', read('series'), z.array(SeriesSchema)),
    deals: validated('deals.json', read('deals'), z.array(DealSchema)),
    sites: validated('sites.json', read('sites'), z.array(SiteRowSchema)),
    ...(() => { const raw = read('estimates'); return raw === undefined ? {} : { estimates: validated('estimates.json', raw, EstimatesSchema) }; })(),
    ...(() => { const raw = read('politics'); return raw === undefined ? {} : { politics: validated('politics.json', raw, PoliticsBuildSchema) }; })(),
  };
}

const key = (entityId: string, metric: string, quarter: string, segment?: string) =>
  `${entityId}|${metric}|${quarter}|${segment ?? ''}`;

export function asOfView(build: BuildData, asOf: string): AsOfData {
  // Latest-filed known version per entity|metric|quarter|segment (same rule as valueAsOf, plus segment). Built on the
  // first fact() call, and series filtered on first use, so views that only need deals (the schedule rebuilt each
  // quarter of a rolling backtest) stay cheap.
  let facts: Map<string, FinancialFact> | undefined;
  const factIndex = () => {
    if (facts) return facts;
    facts = new Map();
    for (const f of build.facts) {
      if (f.asKnownAt > asOf) continue;
      const k = key(f.entityId, f.metric, f.quarter, f.segment);
      const prev = facts.get(k);
      if (!prev || f.asKnownAt >= prev.asKnownAt) facts.set(k, f);
    }
    return facts;
  };
  const rawSeries = new Map(build.series.map(s => [s.id, s]));
  const seriesById = new Map<string, SeriesPoint[]>();
  const seriesOf = (id: string): SeriesPoint[] => {
    let pts = seriesById.get(id);
    if (!pts) { pts = rawSeries.get(id)?.points.filter(p => p.asKnownAt <= asOf) ?? []; seriesById.set(id, pts); }
    return pts;
  };

  // Terms known only after asOf (terms.asKnownAt > asOf) are hidden: reduced to unknowns.
  const deals: DealView[] = build.deals
    .filter(d => d.announced <= asOf)
    .map(d => {
      const statusHistory = d.statusHistory.filter(s => s.asKnownAt <= asOf);
      // Latest event date wins; ties go to the later asKnownAt, then the later array position.
      let latest: (typeof statusHistory)[number] | undefined;
      for (const s of statusHistory) {
        if (!latest || s.date > latest.date || (s.date === latest.date && s.asKnownAt >= latest.asKnownAt)) latest = s;
      }
      const statusAsOf: DealStatus = latest ? latest.status : 'announced';
      if (d.terms.asKnownAt !== undefined && d.terms.asKnownAt > asOf) {
        return { ...d, statusHistory, statusAsOf, termsHidden: true as const,
          terms: { recourse: 'unknown' as const, takeOrPay: 'unknown' as const, hellOrHighWater: 'unknown' as const } };
      }
      return { ...d, statusHistory, statusAsOf };
    });

  // Latest version of each site known by asOf (ties: later file position wins).
  let sites: SiteRow[] | undefined;
  const sitesAsOf = () => {
    if (sites) return sites;
    const latest = new Map<string, SiteRow>();
    for (const r of build.sites ?? []) {
      if (r.asKnownAt > asOf) continue;
      const prev = latest.get(r.siteId);
      if (!prev || r.asKnownAt >= prev.asKnownAt) latest.set(r.siteId, r);
    }
    return (sites = [...latest.values()]);
  };

  return {
    asOf,
    entities: build.entities,
    fact: (entityId, metric, quarter, segment) => factIndex().get(key(entityId, metric, quarter, segment)),
    series: id => seriesOf(id),
    deals,
    get sites() { return sitesAsOf(); },
    politics: { rows: (build.politics?.rows ?? []).filter(r => r.asKnownAt <= asOf), states: build.politics?.states ?? [] },
    ...(build.estimates ? { estimates: build.estimates } : {}),
  };
}

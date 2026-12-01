// Data-centre sites (Step A, design 2026-12-01 §5.1): data/manual/sites.csv -> SiteRow[]. One row per version of a
// site as known at a date (as_known_at), each with its own source, like data/manual/series.csv.
import { parseCsv } from './csv';
import { SiteRowSchema, type SiteRow } from './schema';

const COLUMNS = ['site_id', 'owner', 'region', 'mw', 'connection', 'expected_energised', 'energised_mw', 'as_known_at',
  'source_url', 'source_title', 'retrieved', 'status'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse and check every row; throws naming the row on an unknown owner or region, a bad date or number, or energised_mw > mw. */
export function loadSites(csv: string, entityIds: ReadonlySet<string>, regionIds: ReadonlySet<string>): SiteRow[] {
  return parseCsv(csv).map((r, i) => {
    const where = `sites row ${i + 2} (${r.site_id ?? '?'})`;
    for (const c of COLUMNS) if (!(c in r)) throw new Error(`${where}: missing column ${c}`);
    for (const c of ['expected_energised', 'as_known_at', 'retrieved'] as const)
      if (!(c === 'expected_energised' && r[c].trim() === '') && !DATE.test(r[c].trim())) throw new Error(`${where}: ${c} is not a YYYY-MM-DD date: "${r[c]}"`);
    const num = (c: 'mw' | 'energised_mw') => {
      const v = Number(r[c].trim());
      if (r[c].trim() === '' || !Number.isFinite(v)) throw new Error(`${where}: ${c} is not a number: "${r[c]}"`);
      return v;
    };
    const owner = r.owner.trim(), region = r.region.trim();
    if (!entityIds.has(owner)) throw new Error(`${where}: unknown owner ${owner} (not in config/entities.json)`);
    if (!regionIds.has(region)) throw new Error(`${where}: unknown region ${region} (not in config/power-regions.json)`);
    const mw = num('mw'), energisedMw = num('energised_mw');
    if (energisedMw > mw) throw new Error(`${where}: energised_mw ${energisedMw} exceeds mw ${mw}`);
    const parsed = SiteRowSchema.safeParse({ siteId: r.site_id.trim(), owner, region, mw, connection: r.connection.trim(),
      expectedEnergised: r.expected_energised.trim() || undefined, energisedMw, asKnownAt: r.as_known_at.trim(), sourceUrl: r.source_url.trim(),
      sourceTitle: r.source_title.trim(), retrieved: r.retrieved.trim(), status: r.status.trim() });
    if (!parsed.success) throw new Error(`${where}: ${parsed.error.issues.map(x => `${x.path.join('.')}: ${x.message}`).join('; ')}`);
    return parsed.data;
  });
}

/** Region ids from config/power-regions.json. */
export interface PowerRegion { id: string; name: string; kind: 'nerc-area' | 'us-other' | 'rest-of-world' }

// Phase 4 series derived from saved public snapshots (data/raw/epoch, data/raw/ramp, data/raw/openrouter). Pure
// functions: snapshot text in, data/manual-style CSV rows out. scripts/data/derive-phase4.ts writes the files.
import { parseCsv } from './csv';

export interface Row {
  series_id: string; name: string; unit: string; provider: string; kind: 'indicator'; date: string; value: number;
  as_known_at: string; source_url: string; source_title: string; retrieved: string;
  status: 'primary-filing' | 'primary-company' | 'secondary' | 'unverified';
}

export const COLUMNS: (keyof Row)[] = ['series_id', 'name', 'unit', 'provider', 'kind', 'date', 'value', 'as_known_at',
  'source_url', 'source_title', 'retrieved', 'status'];

/** Epoch organisation name → model entity id (labs inside a parent company map to the parent). */
export function epochLab(org: string): string | undefined {
  if (org === 'OpenAI') return 'openai';
  if (org === 'Anthropic') return 'anthropic';
  if (/Google|DeepMind/.test(org)) return 'alphabet';
  if (org === 'xAI') return 'spacex';
  if (org === 'Meta AI') return 'meta';
  if (org === 'Mistral AI') return 'mistral';
  return undefined;
}

const OPENROUTER_LAB: Record<string, string> = { openai: 'openai', anthropic: 'anthropic', google: 'alphabet', 'x-ai': 'spacex', mistralai: 'mistral', 'meta-llama': 'meta' };
const OPEN_WEIGHT_PROVIDERS = new Set(['deepseek', 'qwen', 'meta-llama', 'moonshotai', 'z-ai']);
const FRONTIER_PROVIDERS = new Set(['openai', 'anthropic', 'google']);

/** Blended price per million tokens, 3 input : 1 output (the Artificial Analysis convention). */
export const blended = (inputPerM: number, outputPerM: number) => Math.round(((3 * inputPerM + outputPerM) / 4) * 1e4) / 1e4;

export function quarterEnd(date: string): string {
  const y = date.slice(0, 4), m = Number(date.slice(5, 7));
  return [`${y}-03-31`, `${y}-06-30`, `${y}-09-30`, `${y}-12-31`][Math.floor((m - 1) / 3)];
}

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const monthEnd = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** One point per (series, date): keeps the largest value (the flagship when a lab releases several models that day). */
function dedupe(rows: Row[]): Row[] {
  const best = new Map<string, Row>();
  for (const r of rows) {
    const k = `${r.series_id}|${r.date}`;
    const b = best.get(k);
    if (!b || r.value > b.value) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => a.series_id.localeCompare(b.series_id) || a.date.localeCompare(b.date));
}

const ECI_URL = 'https://epoch.ai/data/eci_scores.csv';
const ECI_NOTE = 'ECI computed by Epoch AI from public benchmark results (dated at model release)';

/** lab-quality-<lab> (each lab's model scores), lab-quality-open (open-weight models) and policy-ai-gap (best US minus
 *  best China score at each quarter end). */
export function deriveQuality(eciCsv: string, retrieved: string): { quality: Row[]; gap: Row[] } {
  const models = parseCsv(eciCsv).map(r => ({ model: r['Display name'] || r.Model, eci: Number(r.eci), date: r.date,
    org: r.Organization, country: r['Country (of organization)'], open: r['Accessibility group'] === 'Open weights' }))
    .filter(m => Number.isFinite(m.eci) && /^\d{4}-\d\d-\d\d$/.test(m.date) && m.date <= retrieved);
  const base = { unit: 'ECI (Epoch Capabilities Index)', provider: 'Epoch AI', kind: 'indicator' as const, source_url: ECI_URL, retrieved, status: 'secondary' as const };
  const quality: Row[] = [];
  for (const m of models) {
    const lab = epochLab(m.org);
    const point = { date: m.date, value: m.eci, as_known_at: m.date, source_title: `${m.model} (${m.org}): ${ECI_NOTE}` };
    if (lab) quality.push({ ...base, ...point, series_id: `lab-quality-${lab}`, name: `Capability score of ${lab}'s models (Epoch ECI)` });
    if (m.open) quality.push({ ...base, ...point, series_id: 'lab-quality-open', name: 'Capability score of open-weight models (Epoch ECI)' });
  }
  const gap: Row[] = [];
  const ends = [...new Set(models.map(m => quarterEnd(m.date)))].filter(q => q <= retrieved).sort();
  for (const q of ends) {
    const best = (c: string) => Math.max(...models.filter(m => m.country === c && m.date <= q).map(m => m.eci));
    const us = best('United States of America'), cn = best('China');
    if (!Number.isFinite(us) || !Number.isFinite(cn)) continue;
    gap.push({ ...base, series_id: 'policy-ai-gap', name: 'Best US model score minus best China model score (Epoch ECI)', date: q,
      value: Math.round((us - cn) * 100) / 100, as_known_at: q, source_title: `Best US ${us} vs best China ${cn} among models released by ${q}: ${ECI_NOTE}` });
  }
  return { quality: dedupe(quality), gap };
}

/** "$3 / 1M input tokens,$15 / 1M output tokens" → blended price, or undefined when either side is missing. */
export function parseEpochPrice(text: string): number | undefined {
  const pick = (side: 'input' | 'output') => {
    const m = text.match(new RegExp(`\\$([0-9.]+)\\s*/\\s*1?M ${side}`, 'i'));
    return m ? Number(m[1]) : undefined;
  };
  const i = pick('input'), o = pick('output');
  return i !== undefined && o !== undefined ? blended(i, o) : undefined;
}

interface OpenRouterModel { id: string; created: number; pricing: { prompt?: string | null; completion?: string | null } }

/** lab-price-<lab> at each model's release: Epoch's recorded API prices (older models) and OpenRouter list prices
 *  (current models, dated at listing). */
export function derivePrices(frontierCsv: string, openrouter: { data: OpenRouterModel[] }, retrieved: string): Row[] {
  const base = { unit: 'USD per million tokens (3 input : 1 output)', kind: 'indicator' as const, retrieved, status: 'secondary' as const };
  const rows: Row[] = [];
  for (const r of parseCsv(frontierCsv)) {
    const lab = epochLab(r.Organization), price = parseEpochPrice(r['API prices'] ?? '');
    const date = r['Publication date'];
    if (!lab || price === undefined || !/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    rows.push({ ...base, provider: 'Epoch AI and OpenRouter', series_id: `lab-price-${lab}`, name: `List API price of ${lab}'s models`, date,
      value: price, as_known_at: date, source_url: 'https://epoch.ai/data/frontier_ai_models.csv', source_title: `${r.Model}: API price recorded by Epoch AI` });
  }
  for (const m of listed(openrouter)) {
    const lab = OPENROUTER_LAB[m.provider];
    if (!lab) continue;
    rows.push({ ...base, provider: 'Epoch AI and OpenRouter', series_id: `lab-price-${lab}`, name: `List API price of ${lab}'s models`, date: m.date,
      value: m.price, as_known_at: m.date, source_url: 'https://openrouter.ai/api/v1/models', source_title: `${m.id}: OpenRouter list price at retrieval, dated at listing` });
  }
  return dedupe(rows);
}

function listed(openrouter: { data: OpenRouterModel[] }) {
  return openrouter.data.flatMap(m => {
    if (m.id.includes(':')) return []; // :batch, :free and other variants
    const i = Number(m.pricing.prompt) * 1e6, o = Number(m.pricing.completion) * 1e6;
    if (!(i > 0) || !(o > 0)) return [];
    return [{ id: m.id, provider: m.id.split('/')[0], date: new Date(m.created * 1000).toISOString().slice(0, 10), price: blended(i, o) }];
  });
}

/** compute-per-task-frontier / -open: the dearest model listed in each quarter by frontier labs and by open-weight
 *  providers. Price per token is the public proxy for compute per unit of work. */
export function deriveComputePerTask(openrouter: { data: OpenRouterModel[] }, retrieved: string): Row[] {
  const rows: Row[] = [];
  for (const m of listed(openrouter)) {
    const cls = FRONTIER_PROVIDERS.has(m.provider) ? 'frontier' : OPEN_WEIGHT_PROVIDERS.has(m.provider) ? 'open' : undefined;
    const q = quarterEnd(m.date);
    if (!cls || q > retrieved) continue;
    rows.push({ series_id: `compute-per-task-${cls}`, name: `Price per million tokens of the dearest ${cls === 'open' ? 'open-weight' : 'frontier-lab'} model listed in the quarter`,
      unit: 'USD per million tokens (3 input : 1 output)', provider: 'OpenRouter', kind: 'indicator', date: q, value: m.price, as_known_at: q,
      source_url: 'https://openrouter.ai/api/v1/models', source_title: `${m.id}: OpenRouter list price at retrieval; proxy for compute per task`, retrieved, status: 'secondary' });
  }
  return dedupe(rows);
}

const RAMP_VENDOR: Record<string, string> = { OpenAI: 'openai', Anthropic: 'anthropic', xAI: 'spacex', DeepSeek: 'deepseek', 'Mistral AI': 'mistral' };
/** Same publication lag as FRED RAMPAIALL (config/fred-series.json). */
export const RAMP_LAG_DAYS = 45;

/** vendor-share-<lab>: share of US businesses on Ramp paying each AI vendor, by month. */
export function deriveVendorShare(ramp: { vendors: { date_month: string; vendor: string; adoption_rate_pct: number }[] }, retrieved: string): Row[] {
  return dedupe(ramp.vendors.flatMap(v => {
    const id = RAMP_VENDOR[v.vendor];
    if (!id || !Number.isFinite(v.adoption_rate_pct)) return [];
    const date = monthEnd(v.date_month);
    const known = [addDays(date, RAMP_LAG_DAYS), retrieved].sort()[0];
    return [{ series_id: `vendor-share-${id}`, name: `Share of US businesses paying ${v.vendor} (Ramp AI Index)`, unit: '%', provider: 'Ramp',
      kind: 'indicator' as const, date, value: Math.round(v.adoption_rate_pct * 1e4) / 1e4, as_known_at: known < date ? date : known,
      source_url: 'https://ramp.com/data/ai-index', source_title: `Ramp AI Index vendor adoption, ${v.date_month.slice(0, 7)}`, retrieved, status: 'primary-company' as const }];
  }));
}

export function toCsv(rows: Row[]): string {
  const cell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [COLUMNS.join(','), ...rows.map(r => COLUMNS.map(c => cell(r[c])).join(','))].join('\n') + '\n';
}

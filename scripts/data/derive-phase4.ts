/**
 * Writes the phase 4 series files in data/manual/ from saved public snapshots:
 *   lab-quality.csv, lab-prices.csv, compute-per-task.csv, ai-vendor-share.csv, policy-drivers.csv.
 * With --fetch it first refreshes the snapshots (Epoch AI, OpenRouter, Ramp AI Index) into data/raw/.
 * Hand-entered files (deal-realisation, export-policy-events, construction-delays) are not touched.
 *
 *   npx tsx scripts/data/derive-phase4.ts [--fetch]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deriveComputePerTask, derivePrices, deriveQuality, deriveVendorShare, toCsv } from '../../src/data/phase4-derive';

const RAW = 'data/raw';

async function fetchSnapshots(retrieved: string): Promise<void> {
  const get = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.text(); };
  writeFileSync(`${RAW}/epoch/eci_scores.csv`, await get('https://epoch.ai/data/eci_scores.csv'));
  const frontier = await get('https://epoch.ai/data/frontier_ai_models.csv');
  writeFileSync(`${RAW}/epoch/frontier_ai_models.csv`, frontier); // full file; the derivation reads only a few columns
  const or = JSON.parse(await get('https://openrouter.ai/api/v1/models')) as { data: { id: string; created: number; pricing: Record<string, string> }[] };
  writeFileSync(`${RAW}/openrouter/models.json`, JSON.stringify({ retrieved, source: 'https://openrouter.ai/api/v1/models',
    data: or.data.map(m => ({ id: m.id, created: m.created, pricing: { prompt: m.pricing.prompt, completion: m.pricing.completion } })) }, null, 0));
  // Ramp embeds its monthly series in the page as JSON objects.
  const page = (await get('https://ramp.com/data/ai-index')).replace(/\\"/g, '"');
  const objs = (page.match(/\{"date_month"[^{}]*\}/g) ?? []).map(o => { try { return JSON.parse(o); } catch { return undefined; } }).filter(Boolean);
  const vendors = objs.filter(o => 'vendor' in o);
  if (vendors.length === 0) throw new Error('ramp.com/data/ai-index: no vendor series found in the page (layout changed?)');
  writeFileSync(`${RAW}/ramp/ai-index.json`, JSON.stringify({ retrieved, source: 'https://ramp.com/data/ai-index', vendors }, null, 0));
}

async function main(): Promise<void> {
  const fetchFirst = process.argv.includes('--fetch');
  const today = new Date().toISOString().slice(0, 10);
  if (fetchFirst) await fetchSnapshots(today);
  const openrouter = JSON.parse(readFileSync(`${RAW}/openrouter/models.json`, 'utf8'));
  const ramp = JSON.parse(readFileSync(`${RAW}/ramp/ai-index.json`, 'utf8'));
  const retrieved = openrouter.retrieved as string;
  const { quality, gap } = deriveQuality(readFileSync(`${RAW}/epoch/eci_scores.csv`, 'utf8'), retrieved);
  writeFileSync('data/manual/lab-quality.csv', toCsv(quality));
  writeFileSync('data/manual/policy-drivers.csv', toCsv(gap));
  writeFileSync('data/manual/lab-prices.csv', toCsv(derivePrices(readFileSync(`${RAW}/epoch/frontier_ai_models.csv`, 'utf8'), openrouter, retrieved)));
  writeFileSync('data/manual/compute-per-task.csv', toCsv(deriveComputePerTask(openrouter, retrieved)));
  writeFileSync('data/manual/ai-vendor-share.csv', toCsv(deriveVendorShare(ramp, ramp.retrieved)));
  console.log(`phase 4 series written (snapshots retrieved ${retrieved})`);
}

main().catch(e => { console.error(e.message); process.exit(1); });

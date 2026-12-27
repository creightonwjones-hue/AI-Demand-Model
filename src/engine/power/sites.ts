// Power at the firm level (Step A, design 2026-12-01 §5.1): data-centre sites, when their power is energised, and
// requests for more. Games mode only — s.power is undefined in rules mode, so the rules reference is unchanged.
//
// Evidence (research_notes/power/2026-12-01-papers.md): regional energy does not establish that a site can be served;
// grid upgrades take 5–10 years (Chen et al. §IV-A; Mughees et al. §IV); announced loads are discounted by firmness and
// energised over a multi-year ramp (PJM large-load process, Mughees et al. §IV-A).
import type { QuarterKey } from '../../data/schema';
import { addQuarters } from '../../data/quarters';
import type { AsOfData } from '../asof';
import type { EngineState } from '../init';
import { param } from '../params';
import { kwAt } from '../supply-path';
import type { EngineParams } from '../types';
import regionsJson from '../../../config/power-regions.json';
import { splitRequest } from '../politics/state';

const KW_PER_MW = 1000;
const REQUEST_TAG = ':req:';
const FLEET_TAG = ':fleet';
const FIRST_FORECAST_YEAR = 2026, LAST_FORECAST_YEAR = 2035; // NERC 2025 LTRA horizon
const PORTFOLIO_SUFFIX = '-portfolio'; // a site row covering a firm's whole fleet (e.g. coreweave-portfolio)

export const REGION_IDS: readonly string[] = (regionsJson as { regions: { id: string }[] }).regions.map(r => r.id);
/** NERC assessment areas (US). */
export const US_AREAS: readonly string[] = (regionsJson as { regions: { id: string; kind: string }[] }).regions
  .filter(r => r.kind === 'nerc-area').map(r => r.id);

export interface SiteState {
  id: string;
  owner: string;
  region: string;
  /** Two-letter US state when known (a site row's state, or a request split by state); absent otherwise — then only
   *  federal rules reach the site (politics design §6). */
  state?: string;
  mw: number;
  connection: 'firm' | 'non-firm' | 'onsite';
  /** First quarter the MW are energised. */
  energisedQuarter: QuarterKey;
  /** Share of the MW counted (ghost-demand discount for loads far beyond the firm horizon). */
  derate: number;
  /** Model-made (a fleet or a request), not a site row from the data. */
  aggregate: boolean;
}

export interface PowerState {
  sites: SiteState[];
  /** MW a cloud needs for its GPUs but does not have energised this quarter (players/power.ts reads it). */
  stuckMw: Record<string, number>;
  /** Regions short of power this quarter (margin below reference, or requests beyond headroom); set by powerStep. */
  stressed?: Record<string, boolean>;
  /** Share of non-firm MW the grid operator cuts in a stressed quarter (param nonFirmCurtailmentShare). */
  curtailShare: number;
}

/** Accelerators bought in quarter q that a power capacity can run. */
export const acceleratorsFor = (mw: number, p: EngineParams, q: QuarterKey): number =>
  (mw * KW_PER_MW * param(p, 'powerLoadFactor')) / kwAt(p, q);
/** MW needed to run `units` accelerators bought in quarter q. */
export const mwFor = (units: number, p: EngineParams, q: QuarterKey): number =>
  (units * kwAt(p, q)) / (KW_PER_MW * param(p, 'powerLoadFactor'));

const dateQuarter = (iso: string): QuarterKey => `${iso.slice(0, 4)}Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}` as QuarterKey;
const latest = (view: AsOfData, id: string) => view.series(id).at(-1)?.value;

/** Anticipated minus reference reserve margin (pp) for the region and the quarter's year; US-wide peak-weighted for
 *  'us-other'; undefined where there is no data (rest of world). */
export function regionMarginPp(view: AsOfData, region: string, q: QuarterKey): number | undefined {
  const y = Math.min(LAST_FORECAST_YEAR, Math.max(FIRST_FORECAST_YEAR, Number(q.slice(0, 4))));
  if (region !== 'us-other') return latest(view, `adequacy-margin-${region}-${y}`);
  let num = 0, den = 0;
  for (const a of US_AREAS) {
    const m = latest(view, `adequacy-margin-${a}-${y}`), d = latest(view, `peak-demand-${a}-${y}`);
    if (m === undefined || d === undefined) continue;
    num += m * d; den += d;
  }
  return den > 0 ? num / den : undefined;
}

/** Quarters from a power request to energisation: the base delay, or the grid-upgrade time where the region's margin
 *  is below its reference level (upgrades needed). */
export function connectionDelayQuarters(view: AsOfData, region: string, q: QuarterKey, p: EngineParams): number {
  const base = param(p, 'defaultConnectionDelayQuarters');
  const m = regionMarginPp(view, region, q);
  const upgrade = latest(view, 'interconnection-duration-us');
  return m !== undefined && m < 0 && upgrade !== undefined ? Math.max(base, upgrade) : base;
}

/** MW of new load a region can take beyond its own forecast in the quarter's year: the positive part of (anticipated −
 *  reference reserve margin) × net internal demand (NERC LTRA); all US areas for 'us-other'; no limit outside the US. */
export function regionalHeadroomMw(view: AsOfData, region: string, q: QuarterKey): number {
  const y = Math.min(LAST_FORECAST_YEAR, Math.max(FIRST_FORECAST_YEAR, Number(q.slice(0, 4))));
  const one = (a: string) => {
    const m = latest(view, `adequacy-margin-${a}-${y}`), d = latest(view, `peak-demand-${a}-${y}`);
    return m === undefined || d === undefined ? undefined : (Math.max(0, m) / 100) * d;
  };
  if (region === 'us-other') return US_AREAS.reduce((t, a) => t + (one(a) ?? 0), 0);
  return one(region) ?? Infinity;
}

/** Extra wait for a request that needs grid upgrades: upgrade time − base delay (0 without upgrade data). */
const upgradeWait = (view: AsOfData, p: EngineParams): number =>
  Math.max(0, (latest(view, 'interconnection-duration-us') ?? 0) - param(p, 'defaultConnectionDelayQuarters'));

/** Extra wait beyond the base delay: firms plan power a base delay ahead, so only upgrade waits strand GPUs. */
export const extraDelayQuarters = (view: AsOfData, region: string, q: QuarterKey, p: EngineParams): number =>
  connectionDelayQuarters(view, region, q, p) - param(p, 'defaultConnectionDelayQuarters');

const life = (p: EngineParams) => param(p, 'gpuEconomicLifeQuarters');
/** A cloud's accelerators bought within their economic life. */
export function cloudUnits(s: EngineState, cloud: string, p: EngineParams): number {
  const from = addQuarters(s.grid.quarters[s.q], -life(p));
  return (s.ledger.sheets[cloud]?.chipVintages ?? []).reduce((t, v) => (v.quarter >= from ? t + v.units : t), 0);
}

/** MW those accelerators need, each at the power of its own generation. */
export function cloudMw(s: EngineState, cloud: string, p: EngineParams): number {
  const from = addQuarters(s.grid.quarters[s.q], -life(p));
  return (s.ledger.sheets[cloud]?.chipVintages ?? []).reduce((t, v) => (v.quarter >= from ? t + mwFor(v.units, p, v.quarter) : t), 0);
}

function regionOf(view: AsOfData, owner: string): string {
  let best: { region: string; mw: number } | undefined;
  for (const r of view.sites) if (r.owner === owner && (!best || r.mw > best.mw)) best = { region: r.region, mw: r.mw };
  return best?.region ?? 'us-other';
}

/** Site state at the forecast start: each cloud's fleet (energised for the GPUs it has, or its reported active power if
 *  larger) plus every site row's pending MW, energised on its stated date, after the delay when late, or over a ramp
 *  of the connection delay when no date is stated. */
export function initPower(view: AsOfData, s: EngineState, p: EngineParams, clouds: readonly string[]): PowerState {
  const startQ = s.grid.quarters[s.q];
  const asOfQ = dateQuarter(view.asOf);
  const firmEnd = addQuarters(startQ, param(p, 'firmHorizonQuarters'));
  const sites: SiteState[] = [];
  const cloudSet = new Set(clouds);
  const atLeastStart = (q: QuarterKey) => (q < startQ ? startQ : q);
  const add = (id: string, r: { owner: string; region: string; state?: string; connection: SiteState['connection'] }, mw: number, q: QuarterKey, aggregate = false) => {
    if (mw <= 0) return;
    sites.push({ id, owner: r.owner, region: r.region, ...(r.state ? { state: r.state } : {}), connection: r.connection, mw, energisedQuarter: atLeastStart(q),
      derate: q > firmEnd ? param(p, 'ghostDerateNonFirm') : 1, aggregate });
  };
  for (const r of view.sites) {
    const portfolio = r.siteId.endsWith(PORTFOLIO_SUFFIX);
    // A cloud's energised MW are inside its fleet; other owners' energised MW are their own site.
    if (!cloudSet.has(r.owner) && r.energisedMw > 0) add(`${r.siteId}:on`, r, r.energisedMw, startQ);
    const pending = r.mw - r.energisedMw;
    if (pending <= 0) continue;
    if (r.expectedEnergised !== undefined && !portfolio) {
      const e = dateQuarter(r.expectedEnergised);
      add(`${r.siteId}:pending`, r, pending, e >= asOfQ ? e : addQuarters(asOfQ, connectionDelayQuarters(view, r.region, asOfQ, p)));
      continue;
    }
    const knownQ = dateQuarter(r.asKnownAt);
    const d = Math.max(1, connectionDelayQuarters(view, r.region, knownQ, p));
    for (let k = 1; k <= d; k++) add(`${r.siteId}:ramp${k}`, r, pending / d, addQuarters(knownQ, k));
  }
  for (const c of clouds) {
    if (!s.ledger.sheets[c]) continue;
    const reported = view.sites.filter(r => r.owner === c && r.siteId.endsWith(PORTFOLIO_SUFFIX)).reduce((t, r) => t + r.energisedMw, 0);
    const mw = Math.max(cloudMw(s, c, p), reported);
    if (mw > 0) sites.push({ id: `${c}${FLEET_TAG}`, owner: c, region: regionOf(view, c), connection: 'firm', mw,
      energisedQuarter: s.grid.quarters[0], derate: 1, aggregate: true });
  }
  return { sites, stuckMw: {}, curtailShare: param(p, 'nonFirmCurtailmentShare') };
}

/** MW energised for an owner by grid quarter qi (0 when it has none, or in rules mode). */
export function energisedMw(s: EngineState, owner: string, qi: number): number {
  if (!s.power) return 0;
  const q = s.grid.quarters[Math.min(qi, s.grid.quarters.length - 1)];
  let mw = 0;
  for (const x of s.power.sites) {
    if (x.owner !== owner || x.energisedQuarter > q) continue;
    const cut = x.connection === 'non-firm' && s.power.stressed?.[x.region] ? s.power.curtailShare : 0;
    mw += x.mw * x.derate * (1 - cut);
  }
  return mw;
}

/** All MW an owner has energised or on the way. */
export function pipelineMw(s: EngineState, owner: string): number {
  return (s.power?.sites ?? []).reduce((t, x) => (x.owner === owner ? t + x.mw * x.derate : t), 0);
}

/** Start of each forecast quarter: clouds whose GPUs need more power than is energised (or already requested) request it — energised
 *  at once where the grid is healthy (planned a base delay ahead), after the extra upgrade wait where it is stressed. */
export function powerStep(s: EngineState, view: AsOfData, p: EngineParams, clouds: readonly string[]): void {
  if (!s.power) return;
  const q = s.grid.quarters[s.q];
  const stressed: Record<string, boolean> = {};
  for (const x of s.power.sites) if (!(x.region in stressed)) {
    const m = regionMarginPp(view, x.region, q);
    stressed[x.region] = m !== undefined && m < 0;
  }
  s.power.stressed = stressed;
  for (const c of clouds) {
    if (s.active[c] === false || s.defaulted[c]) continue;
    const need = cloudMw(s, c, p);
    // Shortfall against power energised now plus requests already waiting (announced sites ramping in later do not
    // cover GPUs bought now: firms plan a base delay ahead, so they request what they lack).
    const waiting = s.power.sites.reduce((t, x) => (x.owner === c && x.id.includes(REQUEST_TAG) && x.energisedQuarter > q ? t + x.mw : t), 0);
    const short = need - energisedMw(s, c, s.q) - waiting;
    if (short > 1e-9) {
      const home = s.power.sites.find(x => x.id === `${c}${FLEET_TAG}`)?.region ?? regionOf(view, c);
      // Politics (design 2026-12-19 §6): the request splits over the region's states by load share and policy; when every
      // state there is closed it goes to the firm's other region with the most headroom, else it waits (stays stuck).
      let region = home, split = splitRequest(s, home, short, p);
      if (split === null) {
        const others = [...new Set([...s.power.sites.filter(x => x.owner === c).map(x => x.region), ...view.sites.filter(r => r.owner === c).map(r => r.region)])]
          .filter(r => r !== home).sort((a, b) => regionalHeadroomMw(view, b, q) - regionalHeadroomMw(view, a, q));
        for (const r of others) { const sp = splitRequest(s, r, short, p); if (sp !== null) { region = r; split = sp; break; } }
      }
      if (split !== null) {
        let wait = extraDelayQuarters(view, region, q, p);
        // Requests beyond the region's adequacy headroom wait for grid upgrades too. Owners that defaulted or left hold none.
        const taken = s.power.sites.reduce((t, x) => (x.region === region && x.id.includes(REQUEST_TAG) && s.active[x.owner] !== false
          && !s.defaulted[x.owner] ? t + x.mw : t), 0);
        if (taken + short > regionalHeadroomMw(view, region, addQuarters(q, wait))) wait = Math.max(wait, upgradeWait(view, p));
        const pieces = split.length ? split.map(x => ({ id: `${c}${REQUEST_TAG}${q}:${x.state}`, state: x.state, mw: x.mw }))
          : [{ id: `${c}${REQUEST_TAG}${q}`, state: undefined, mw: short }];
        for (const x of pieces) s.power.sites.push({ id: x.id, owner: c, region, ...(x.state ? { state: x.state } : {}), connection: 'firm', mw: x.mw,
          energisedQuarter: addQuarters(q, wait), derate: 1, aggregate: true });
      }
    }
    s.power.stuckMw[c] = Math.max(0, need - energisedMw(s, c, s.q));
  }
}

// Stuck clouds (Step A, design 2026-12-01 §5.1): a cloud whose requested power is waiting for the grid chooses to wait,
// build on-site gas (1–2 years, dearer — Mughees et al. 2026 Table III) or take a non-firm connection (faster; the grid
// operator cuts it while the region is stressed — Mughees et al. §III-E, §IV-A4). Payoff table over the decision
// horizon: rent from the MW energised earlier, minus gas running cost or expected curtailment.
import { compactRecord, makeRecord } from '../decisions';
import type { EngineState } from '../init';
import { addQuarters } from '../../data/quarters';
import { CLOUDS } from '../layers/clouds';
import { param } from '../params';
import { energisedMw, type SiteState } from '../power/sites';
import type { Conditions, DecisionRecord, EngineParams, Theories } from '../types';
import type { Option } from './hyperscalers';

const REQUEST_TAG = ':req:';
const fmtB = (usd: number) => `$${(usd / 1e9).toFixed(2)}B`;
const quartersBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 4 + Number(b[5]) - Number(a[5]);

export function decidePower(s: EngineState, _c: Conditions, p: EngineParams, _th: Theories): DecisionRecord[] {
  if (!s.power) return [];
  const q = s.grid.quarters[s.q];
  const H = param(p, 'decisionHorizonQuarters');
  const gasQ = param(p, 'onsiteGasBuildQuarters'), nfQ = param(p, 'nonFirmConnectionQuarters');
  const out: DecisionRecord[] = [];
  for (const cloud of CLOUDS) {
    if (s.active[cloud] === false || s.defaulted[cloud]) continue;
    const waiting: SiteState[] = s.power.sites.filter(x => x.owner === cloud && x.id.includes(REQUEST_TAG) && x.connection === 'firm' && x.energisedQuarter > q);
    if (waiting.length === 0) continue;
    const mw = waiting.reduce((t, x) => t + x.mw, 0);
    const wait = Math.min(...waiting.map(x => quartersBetween(q, x.energisedQuarter)));
    const region = waiting[0].region;
    const on = energisedMw(s, cloud, s.q);
    const rentPerMw = on > 0 ? (s.memory[`rent:${cloud}`] ?? 0) / on : 0; // last quarter's rent per energised MW
    const runs = (t: number) => Math.max(0, H - t); // quarters within the horizon the MW would run
    const stressed = s.power.stressed?.[region] ? 1 : 0;
    const value = (t: number) => rentPerMw * mw * runs(t);
    const gasCost = param(p, 'onsiteGasCostPerMwQuarter') * mw * runs(gasQ);
    const curtail = param(p, 'nonFirmCurtailmentShare') * stressed * value(nfQ);
    const options: Option[] = [
      { label: 'Wait', utility: value(wait), parts: { rent: value(wait) } },
      { label: 'Build on-site gas', utility: value(Math.min(wait, gasQ)) - gasCost, parts: { rent: value(Math.min(wait, gasQ)), gasCost: -gasCost } },
      { label: 'Take a non-firm connection', utility: value(Math.min(wait, nfQ)) - curtail, parts: { rent: value(Math.min(wait, nfQ)), curtailment: -curtail } },
    ];
    const rec = makeRecord({ quarter: q, playerId: cloud, game: 'payoff-table', lambda: param(p, 'lambdaPower'), options,
      question: `${Math.round(mw)} MW of requested power is ${wait} quarters away. How to get it?`,
      reason: o => `${o.label}: grid power for ${Math.round(mw)} MW arrives in ${wait} quarters; idle GPUs earn about ${fmtB(rentPerMw * mw)} a quarter; `
        + `gas takes ${gasQ} quarters and costs ${fmtB(param(p, 'onsiteGasCostPerMwQuarter') * mw)} a quarter; a non-firm connection takes ${nfQ} quarters`
        + (stressed ? ` and is cut ${Math.round(param(p, 'nonFirmCurtailmentShare') * 100)}% while ${region} is short of power` : '') });
    const chosen = options[rec.chosen].label;
    for (const x of waiting) {
      if (chosen === 'Build on-site gas') { x.connection = 'onsite'; x.energisedQuarter = minQ(x.energisedQuarter, addQuarters(q, gasQ)); }
      if (chosen === 'Take a non-firm connection') { x.connection = 'non-firm'; x.energisedQuarter = minQ(x.energisedQuarter, addQuarters(q, nfQ)); }
    }
    out.push(compactRecord(rec, false));
  }
  return out;
}

const minQ = <T extends string>(a: T, b: T): T => (a < b ? a : b);

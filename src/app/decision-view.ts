// Decision view (spec §8.4): the small game a company solved in a quarter, drawn in the locked style — a payoff table
// for the capex race, a game tree for sequential moves, bars for bargaining, the honour-vs-contest comparison for a
// guarantee, and options with each theory's share for a policy. Pure: a record in, HTML out.
import { POLITICS_PARTS, politicsName } from '../engine/politics/names';
import { escapeHtml as esc } from '../explorer/format';
import type { GameNode } from '../engine/games';
import type { QuarterKey } from '../data/schema';
import type { DecisionRecord } from '../engine/types';
import { SIGNAL_LABEL, type Signal } from '../engine/players/signal-labels';

const NOTE = 'Most likely choice shown; the range of outcomes (phase 6) varies it.';
const THEORY_NAMES: Record<string, string> = {
  publicInterest: 'Public interest', regulatoryCapture: 'Regulatory capture', publicChoice: 'Public choice',
  baptistsBootleggers: 'Baptists and bootleggers', pathDependence: 'Path dependence',
};
const PART_NAMES: Record<string, string> = {
  surplus: 'Gains from the deal', borrowerOutside: 'Borrower walk-away', lenderOutside: 'Lender walk-away', labOutside: 'Lab walk-away',
  cloudOutside: 'Cloud walk-away', borrowerShare: 'Borrower share', lenderShare: 'Lender share', labShare: 'Lab share', cloudShare: 'Cloud share',
  cost: 'Cost of honouring', lostTrust: 'Trust lost by contesting',
};

const quarterLabel = (q: string) => q.replace(/(\d{4})Q(\d)/, 'Q$2 $1');
const nameOf = (id: string, names: Record<string, string>) => names[id] ?? id;
/** Dollars as $xB; small numbers (utilities in their own units) with two decimals. */
export function fmtValue(v: number): string {
  if (!Number.isFinite(v)) return '–';
  if (Math.abs(v) >= 1e6) return `${v < 0 ? '−' : ''}$${(Math.abs(v) / 1e9).toFixed(1)}B`;
  return `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
}
const pct = (p: number) => `${Math.round(p * 100)}%`;

function bars(items: { label: string; value: number; chosen?: boolean; extra?: string }[]): string {
  const max = Math.max(1e-12, ...items.map(i => Math.abs(i.value)));
  return `<div class="dv-bars">${items.map(i => `<div class="dv-bar${i.chosen ? ' chosen' : ''}"><span class="dv-bl">${esc(i.label)}</span>`
    + `<span class="dv-track"><span class="dv-fill${i.value < 0 ? ' neg' : ''}" style="width:${((Math.abs(i.value) / max) * 100).toFixed(1)}%"></span></span>`
    + `<span class="dv-bv">${esc(i.extra ?? fmtValue(i.value))}</span></div>`).join('')}</div>`;
}

function optionBars(d: DecisionRecord): string {
  return bars(d.options.map((o, i) => ({ label: o.label, value: o.utility, chosen: i === d.chosen, extra: `${fmtValue(o.utility)} · ${pct(o.prob)}` })));
}

function payoffTable(d: DecisionRecord): string {
  const t = d.table;
  if (!t) return optionBars(d);
  return `<p class="dv-cap">Each cell: what the option is worth against the rivals' choice; the dark cell is the most likely outcome.</p><table class="dv-table"><thead><tr><th>${esc(t.rowLabel)}</th>${t.colLabels.map(c => `<th>${esc(c)}</th>`).join('')}<th>Chance</th></tr></thead><tbody>`
    + t.rows.map((r, i) => `<tr${i === t.chosen[0] ? ' class="chosen-row"' : ''}><th>${esc(r.label)}</th>`
      + r.cells.map((c, j) => `<td${i === t.chosen[0] && j === t.chosen[1] ? ' class="chosen"' : ''}>${fmtValue(c)}</td>`).join('')
      + `<td class="dv-p">${d.options[i] ? pct(d.options[i].prob) : ''}</td></tr>`).join('') + '</tbody></table>';
}

/** A tree of at most three levels: root left, leaves right, the chosen path in ink and the rest faded. */
function treeSvg(root: GameNode, names: Record<string, string>): string {
  const leaves: GameNode[] = [];
  const walk = (n: GameNode) => (n.children?.length ? n.children.forEach(walk) : leaves.push(n));
  walk(root);
  // Sized to the panel (one user unit = one pixel): three columns of moves, then leaf payoffs.
  const ROW = 46, COL = 118, W = 568, H = Math.max(ROW, leaves.length * ROW);
  const pos = new Map<GameNode, [number, number]>();
  const place = (n: GameNode, depth: number): number => {
    const y = n.children?.length ? n.children.map(c => place(c, depth + 1)).reduce((a, b) => a + b, 0) / n.children.length
      : leaves.indexOf(n) * ROW + ROW / 2;
    pos.set(n, [12 + depth * COL, y]);
    return y;
  };
  place(root, 0);
  const parts: string[] = [];
  const draw = (n: GameNode) => {
    const [x, y] = pos.get(n)!;
    for (const c of n.children ?? []) {
      const [cx, cy] = pos.get(c)!;
      const on = !!(n.chosen && c.chosen);
      parts.push(`<path class="dv-edge${on ? ' chosen' : ''}" d="M${x + 96},${y} C${x + 108},${y} ${cx - 20},${cy} ${cx - 4},${cy}"/>`
        + (c.prob !== undefined ? `<text class="dv-prob" x="${cx - 6}" y="${cy - 6}" text-anchor="end">${pct(c.prob)}</text>` : ''));
      draw(c);
    }
    const leaf = !n.children?.length;
    parts.push(`<text class="dv-node${n.chosen ? ' chosen' : ''}${n.infeasible ? ' off' : ''}" x="${x}" y="${y + (leaf ? 4 : -2)}">${esc(n.label)}</text>`);
    if (n.mover && !leaf) parts.push(`<text class="dv-mover" x="${x}" y="${y + 11}">${esc(nameOf(n.mover, names))} moves</text>`);
    if (leaf && n.payoffs)
      parts.push(`<text class="dv-pay${n.chosen ? ' chosen' : ''}" x="${x}" y="${y + 18}">${esc(Object.entries(n.payoffs).map(([k, v]) => `${nameOf(k, names)} ${fmtValue(v)}`).join(' · '))}</text>`);
  };
  draw(root);
  const notes = [...new Set(leaves.concat([root]).flatMap(function all(n: GameNode): string[] { return [n.note ?? '', ...(n.children ?? []).flatMap(all)]; }).filter(Boolean))];
  return `<svg class="dv-tree" viewBox="0 0 ${W} ${H}" role="img" aria-label="Game tree">${parts.join('')}</svg>`
    + notes.map(n => `<p class="dv-assume">Assumption: ${esc(n)}</p>`).join('');
}

const CAPEX_PARTS: [string, string][] = [['profit', 'Profit'], ['waiting', 'Waiting cost'], ['behind', 'Missing out'], ['caughtOut', 'Caught out']];

/** Hyperscaler capex (restraint design §8): the chosen option's profit, waiting cost, missing out and caught out, then
 *  the caught-out split by warning sign. Empty for any other decision. */
export function partBars(d: DecisionRecord): string {
  const parts = d.options[d.chosen]?.parts ?? {};
  if (!('waiting' in parts)) return '';
  const main = bars(CAPEX_PARTS.map(([k, label]) => ({ label, value: parts[k] ?? 0 })));
  const split = Object.entries(parts).filter(([k, v]) => k.startsWith('caught:') && v !== 0)
    .map(([k, v]) => ({ label: SIGNAL_LABEL[k.slice('caught:'.length) as Signal] ?? k, value: v }));
  return `<h4>Why this option (in last quarter's AI capex)</h4>${main}${split.length ? `<h4>Caught out, by warning sign</h4>${bars(split)}` : ''}`;
}

function bargaining(d: DecisionRecord): string {
  const parts = d.options[d.chosen]?.parts ?? {};
  const items = Object.entries(parts).filter(([k]) => k in PART_NAMES).map(([k, v]) => ({ label: PART_NAMES[k], value: v, chosen: /Share/.test(k) }));
  const terms = Object.entries(parts).filter(([k]) => !(k in PART_NAMES)).map(([k, v]) => `${k} ${fmtValue(v)}`).join(' · ');
  return bars(items) + (terms ? `<p class="dv-terms">Terms: ${esc(terms)}</p>` : '');
}

/** Congress and the data-centre states (politics design §9): the chosen option's parts, every weight an assumption. */
function politicsBars(d: DecisionRecord): string {
  if (politicsName(d.playerId) === undefined) return '';
  const parts = d.options[d.chosen]?.parts ?? {};
  const items = POLITICS_PARTS.filter(([k]) => k in parts).map(([k, label]) => ({ label: `${label} (assumption)`, value: parts[k] }));
  return items.length ? `<h4>Why this option</h4>${bars(items)}<p class="dv-assume">Assumption: each weight is a judgment prior in the engine settings (politics design §6); state and federal data-centre politics have too little history to fit them.</p>` : '';
}

function policy(d: DecisionRecord, names: Record<string, string>): string {
  const th = d.theories ? `<h4>What drove it</h4>${bars(Object.entries(d.theories).map(([k, v]) => ({ label: THEORY_NAMES[k] ?? k, value: v, extra: pct(v) })))}` : '';
  return (d.tree?.children?.length ? treeSvg(d.tree, names) : '') + optionBars(d) + th + politicsBars(d);
}

export function decisionHtml(d: DecisionRecord, names: Record<string, string>): string {
  const body = d.game === 'payoff-table' ? payoffTable(d) + partBars(d)
    : d.game === 'game-tree' ? (d.tree ? treeSvg(d.tree, names) : optionBars(d))
      : d.game === 'bargaining' ? bargaining(d)
        : d.game === 'repeated' ? bars(d.options.map((o, i) => ({ label: o.label, value: -o.utility, chosen: i === d.chosen, extra: `${fmtValue(-o.utility)} · ${pct(o.prob)}` })))
          : policy(d, names);
  return `<div class="dp-head"><b>${esc(nameOf(d.playerId, names))} · ${esc(quarterLabel(d.quarter))}</b><button type="button" class="dp-close" aria-label="Close">×</button></div>`
    + `<p class="dv-q">${esc(d.question)}</p><p class="dv-reason">${esc(d.reason)}</p>${body}<p class="dv-note">${NOTE}</p>`;
}

/** A company's most recent decision with a real choice (more than one option, or a tree/table) at or before `quarter`. */
export function latestDecision(decisions: readonly DecisionRecord[], entityId: string, quarter: QuarterKey): DecisionRecord | undefined {
  let best: DecisionRecord | undefined;
  for (const d of decisions) {
    if (d.playerId !== entityId || d.quarter > quarter) continue;
    if (d.options.length < 2 && !d.tree && !d.table) continue;
    if (!best || d.quarter > best.quarter) best = d; // within a quarter the first (main) decision wins
  }
  return best;
}

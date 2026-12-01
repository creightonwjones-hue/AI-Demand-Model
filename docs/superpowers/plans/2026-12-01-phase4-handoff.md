# Phase 4 — handoff for the next session (2026-12-01)

Branch `claude/gifted-knuth-kutpla`. Tasks 1–15 are built; the final whole-branch review found no Critical issues and 10
Important ones. Fixes #1–#4 are committed (tests in `tests/engine/final-review-fixes.test.ts`); the calibration,
ablation and baseline were rerun on the honest split. Full ledger: `docs/superpowers/plans/2026-11-30-phase4-midpoint-ledger.md`.

## Status: #5–#10 DONE (2026-12-01) — see the ledger's last `Final:` lines. Kept below for the record.

## Was to do (review Important #5–#10)

Paste the tests below at the end of `tests/engine/final-review-fixes.test.ts` (they fail today), fix each, then run
`npm run engine:ablate && npm run engine:baseline`, `npx vitest run`, `npm run data:check-fresh`, commit and push.
Do it inline (no subagents: the owner asked to save usage).

1. **#5 Suppliers** (`src/engine/players/suppliers.ts` `capacityOptions`): `selling = max(1, H − lead)` leaves one quarter of
   sales; value the addition over H quarters after arrival and charge build cost × H / capacityLifeQuarters.
2. **#6 Data Center to $0 in 2030Q4** (`src/engine/layers/chips.ts` `supplyCapacity`): power headroom ignores GPUs shipped but
   not yet installed (`s.pipeline` kind 'gpus'); subtract them — in games mode only (`s.theories` set) so the rules reference
   (`data/build/engine-baseline-rules.json`) stays byte-identical.
3. **#7 Model loans** (`src/engine/players/deals.ts`): no model loan when `s.plan.creditCapacity[cloud]` is set (the accelerator
   already caps credit); otherwise lend from `private-credit-other` (no lender-specific data) and drop the
   "competing lenders" wording.
4. **#8 Leases all to Microsoft** (`deals.ts`): tied reservation prices pick `CLOUDS[0]`; break ties by spare capacity (least
   contracted inflow relative to last AI capex, memory `aicapex:<cloud>`).
5. **#9 NVIDIA stakes** (`src/engine/players/nvidia.ts` step 4): candidates = debt-funded clouds only.
6. **#10 Realisation on loans** (`deals.ts` `realisationFactors`): skip deals whose first type is `loan` or `spv-financing`.

Then the deferred minors in the ledger, if wanted.

## Failing tests to paste

```ts
describe('5–6: supply keeps up and never drops to zero', () => {
  const run = runOnePath({ build, params, asOf, start: '2026Q3', conditions: cond, theories: shipped });
  it('TSMC adds capacity in several forecast quarters when orders back up', () => {
    const adds = allOn.decisions.filter(d => d.playerId === 'tsmc' && d.options[d.chosen].label !== 'Add nothing');
    expect(adds.length).toBeGreaterThanOrEqual(4);
  });
  it('NVIDIA Data Center revenue stays above zero in every forecast quarter (shipped config and all theories on)', () => {
    for (const r of [run, allOn]) expect(r.nvidia.filter(n => n.quarter >= '2026Q3').every(n => n.dataCenter > 0)).toBe(true);
  });
});

describe('7: model loans respect credit limits and come from the aggregate lender', () => {
  it('no model loan when the financial accelerator already caps the cloud\'s credit', () => {
    const s = fresh();
    s.memory['unfunded:coreweave'] = 5e9;
    s.plan.creditCapacity.coreweave = 1e9;
    decideDeals(s, conditionsAt(cond, s.q), params, games);
    expect(s.plan.newDeals.some(d => d.types[0] === 'loan' && d.payees[0] === 'coreweave')).toBe(false);
  });
  it('without the accelerator a model loan is made by private-credit-other', () => {
    const s = fresh();
    s.memory['unfunded:coreweave'] = 5e9;
    decideDeals(s, conditionsAt(cond, s.q), params, games);
    const loan = s.plan.newDeals.find(d => d.types[0] === 'loan' && d.payees[0] === 'coreweave');
    expect(loan?.payers).toEqual(['private-credit-other']);
  });
});

describe('8: model leases spread across clouds', () => {
  it('leases go to more than one cloud', () => {
    const clouds = new Set(allOn.decisions.filter(d => d.game === 'bargaining' && /lease/i.test(d.question))
      .map(d => /with (\S+) at/.exec(d.reason)?.[1]));
    expect(clouds.size).toBeGreaterThan(1);
  });
});

describe('9: NVIDIA stakes go to funding-short debt-funded clouds only', () => {
  it('never in a cash-funded hyperscaler', () => {
    const stakes = allOn.decisions.filter(d => d.playerId === 'nvidia' && d.question.startsWith('Invest in'));
    expect(stakes.every(d => !/microsoft|alphabet|amazon|meta/.test(d.question))).toBe(true);
  });
});

describe('10: announced-deal realisation never scales loans', () => {
  it('has no factor for a loan deal', () => {
    const f = realisationFactors(asOfView(build, '2026-08-14'), games, params).factors;
    const loans = build.deals.filter(d => ['loan', 'spv-financing'].includes(d.types[0])).map(d => d.id);
    expect(Object.keys(f).filter(id => loans.includes(id))).toEqual([]);
  });
});
```

They use `allOn`, `cond`, `games`, `shipped`, `fresh`, `decideDeals`, `realisationFactors`, `conditionsAt` already imported at the top of that file (re-add any import an editor flags as unused-then-missing).

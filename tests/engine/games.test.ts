import { describe, expect, it } from 'vitest';
import {
  argmaxIndex, dampedBestResponse, kalmanStep, nashBargain, prospectValue, quantal, solveTree, type GameNode,
} from '../../src/engine/games';

describe('quantal choice', () => {
  it('gives equal options equal probability', () => expect(quantal([1, 1, 1], 5)).toEqual([1 / 3, 1 / 3, 1 / 3]));
  it('puts almost all weight on a clearly better option when lambda is high', () => expect(quantal([0, 10], 50)[1]).toBeGreaterThan(0.99));
  it('stays finite with NaN and infinite utilities', () => {
    const p = quantal([NaN, Infinity, 2], 3);
    expect(p.every(Number.isFinite)).toBe(true);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
  it('is uniform when lambda is zero', () => expect(quantal([5, 5], 0)).toEqual([0.5, 0.5]));
  it('is uniform when every utility is non-finite', () => expect(quantal([NaN, -Infinity], 4)).toEqual([0.5, 0.5]));
  it('argmax breaks ties by option order', () => expect(argmaxIndex([0.2, 0.4, 0.4])).toBe(1));
  it('with a fixed scale a bigger advantage gives a higher probability, even between two options', () => {
    expect(quantal([0.1, 0], 50, 1)[0]).toBeGreaterThan(quantal([0.02, 0], 50, 1)[0]);
    expect(quantal([0.1, 0], 50, 1)[0]).toBeCloseTo(Math.exp(5) / (Math.exp(5) + 1), 12);
  });
});

describe('game tree', () => {
  // Debtor pays (−10, +10) or walks; creditor then accepts (−2, +2) or enforces (−6, +5).
  const tree: GameNode = {
    id: 'root', mover: 'debtor', label: 'Debtor', children: [
      { id: 'pay', label: 'Pay', payoffs: { debtor: -10, creditor: 10 } },
      { id: 'walk', label: 'Walk away', mover: 'creditor', children: [
        { id: 'accept', label: 'Accept', payoffs: { debtor: -2, creditor: 2 } },
        { id: 'enforce', label: 'Enforce', payoffs: { debtor: -6, creditor: 5 } },
      ] },
    ],
  };
  it('solves by backward induction and marks the chosen path', () => {
    const t = solveTree(tree, 50);
    const walk = t.children!.find(c => c.chosen)!;
    expect(walk.label).toBe('Walk away');
    expect(walk.children!.find(c => c.chosen)!.label).toBe('Enforce');
    expect(t.payoffs!.debtor).toBeCloseTo(-6, 3);
    expect(t.children!.reduce((a, c) => a + c.prob!, 0)).toBeCloseTo(1, 12);
  });
  it('gives an infeasible branch zero probability', () => {
    const t = solveTree({ id: 'r', mover: 'a', label: 'A', children: [
      { id: 'x', label: 'Impossible', payoffs: { a: 100 }, infeasible: true },
      { id: 'y', label: 'Possible', payoffs: { a: -5 } },
    ] }, 5);
    expect(t.children![0].prob).toBe(0);
    expect(t.children![1].chosen).toBe(true);
    expect(t.payoffs!.a).toBe(-5);
  });
  it('does not mutate the input tree', () => {
    solveTree(tree, 50);
    expect(tree.children![0].prob).toBeUndefined();
  });
});

describe('Nash bargaining', () => {
  it('splits the surplus above both outside options by bargaining power', () =>
    expect(nashBargain(100, 30, 20, 0.5)).toEqual({ a: 55, b: 45, agree: true }));
  it('fails when the surplus does not beat both outside options', () => expect(nashBargain(40, 30, 20, 0.5).agree).toBe(false));
});

describe('prospect value', () => {
  it('weights losses by 2.25 with curvature 0.88 (Tversky & Kahneman 1992)', () =>
    expect(prospectValue(-100)).toBeCloseTo(-2.25 * 100 ** 0.88, 6));
  it('gains are concave', () => expect(prospectValue(100)).toBeCloseTo(100 ** 0.88, 6));
});

describe('Kalman local level', () => {
  it('updates the mean by the Kalman gain', () => {
    const k = kalmanStep({ mean: 0, variance: 1 }, 1, 0.1, 1);
    expect(k.mean).toBeCloseTo(1.1 / 2.1, 6);
    expect(k.variance).toBeCloseTo((1.1 * 1) / 2.1, 6);
  });
});

describe('damped best response', () => {
  it('converges to the fixed point', () => {
    const br = dampedBestResponse(['a', 'b'], (id, o) => 0.5 * (o[id === 'a' ? 'b' : 'a'] ?? 0) + 1, { a: 0, b: 0 },
      { damping: 0.5, maxIter: 200, distance: (x, y) => Math.abs(x - y), tol: 1e-9 });
    expect(br.converged).toBe(true);
    expect(br.profile.a).toBeCloseTo(2, 6);
  });
  it('reports non-convergence at the cap', () => {
    const br = dampedBestResponse(['a'], (_, o) => (o.a ?? 0) + 1, { a: 0 },
      { damping: 1, maxIter: 5, distance: (x, y) => Math.abs(x - y), tol: 1e-9 });
    expect(br).toMatchObject({ converged: false, iterations: 5 });
  });
});

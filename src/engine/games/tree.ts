// Small sequential games (2–3 levels) solved by backward induction with quantal choice at each mover's node.
import { argmaxIndex, quantal } from './quantal';

export interface GameNode {
  id: string;
  /** Player who moves at this node; absent on leaves. */
  mover?: string;
  label: string;
  /** Leaf payoffs by player; on a solved inner node, the expected payoffs under the choice probabilities. */
  payoffs?: Record<string, number>;
  children?: GameNode[];
  /** Probability this node is chosen by its parent's mover (set by solveTree). */
  prob?: number;
  /** On the most likely path (set by solveTree). */
  chosen?: boolean;
  /** Plain-language assumption behind this node's payoffs (e.g. hidden contract terms). */
  note?: string;
  /** The mover cannot take this branch (e.g. lenders are not lending); it gets probability 0. */
  infeasible?: true;
}

/** Returns a solved copy: expected payoffs propagate up, each child gets its choice probability, and the argmax path
 *  from the root is marked `chosen`. The input is not modified. */
export function solveTree(root: GameNode, lambda: number, scale?: number): GameNode {
  const solved = solve(root, lambda, scale);
  markPath(solved);
  return solved;
}

/** `scale`: the game's natural unit (e.g. the shortfall or contract size), so a small difference in payoffs stays a
 *  close call; without it each node scales by its options' spread. */
function solve(node: GameNode, lambda: number, scale?: number): GameNode {
  if (!node.children?.length) return { ...node, payoffs: { ...(node.payoffs ?? {}) } };
  const kids = node.children.map(c => solve(c, lambda, scale));
  const mover = node.mover ?? '';
  // Infeasible branches lose to every feasible one (quantal treats non-finite utilities that way).
  const p = quantal(kids.map(k => (k.infeasible ? -Infinity : k.payoffs?.[mover] ?? 0)), lambda, scale);
  const players = new Set(kids.flatMap(k => Object.keys(k.payoffs ?? {})));
  const payoffs: Record<string, number> = {};
  for (const pl of players) payoffs[pl] = kids.reduce((t, k, i) => t + p[i] * (k.payoffs?.[pl] ?? 0), 0);
  return { ...node, payoffs, children: kids.map((k, i) => ({ ...k, prob: p[i] })) };
}

function markPath(node: GameNode): void {
  node.chosen = true;
  if (!node.children?.length) return;
  const i = argmaxIndex(node.children.map(c => c.prob ?? 0));
  markPath(node.children[i]);
}

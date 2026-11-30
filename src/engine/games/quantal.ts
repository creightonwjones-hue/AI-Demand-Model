// Quantal choice (McKelvey & Palfrey 1995): better options are chosen more often, not always. Utilities are scaled by
// the spread between the best and worst finite option, so one lambda works across games measured in dollars or in index
// points, and adding the same amount to every option (a reference point, a fixed cost) never changes the choice.

/** Choice probabilities: softmax of lambda × u / scale, where scale is the given fixed unit or, by default, the spread
 *  (max u − min u). Use a fixed scale when the size of an advantage should matter (with the default, a two-option
 *  choice sees only which option is better). Non-finite utilities lose to every finite one; all equal or all non-finite
 *  → uniform. Always finite and summing to one. */
export function quantal(utilities: number[], lambda: number, scale?: number): number[] {
  const n = utilities.length;
  if (n === 0) return [];
  const uniform = () => utilities.map(() => 1 / n);
  const finite = utilities.map(u => Number.isFinite(u));
  if (!finite.some(Boolean)) return uniform();
  const fin = utilities.filter((_, i) => finite[i]);
  const unit = scale !== undefined && scale > 0 ? scale : Math.max(...fin) - Math.min(...fin) || 1;
  const z = utilities.map((u, i) => (finite[i] ? (lambda * u) / unit : -Infinity));
  const top = Math.max(...z);
  if (!Number.isFinite(top)) return uniform();
  const e = z.map(v => (Number.isFinite(v) ? Math.exp(v - top) : 0));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map(v => v / sum);
}

/** First index of the largest probability (ties break by option order). */
export function argmaxIndex(p: number[]): number {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
  return best;
}

/**
 * Damped best response: every player responds to the others' current profile, then moves only `damping` of the way
 * there. Stops when no player moves more than `tol`, or at `maxIter` (recorded as not converged).
 */
export function dampedBestResponse<S>(
  players: string[],
  respond: (id: string, others: Record<string, S>) => S,
  init: Record<string, S>,
  opts: { damping: number; maxIter: number; distance: (a: S, b: S) => number; tol: number; mix?: (from: S, to: S, w: number) => S },
): { profile: Record<string, S>; iterations: number; converged: boolean } {
  const mix = opts.mix ?? ((a: S, b: S, w: number) => ((a as unknown as number) * (1 - w) + (b as unknown as number) * w) as unknown as S);
  let profile = { ...init };
  for (let it = 1; it <= opts.maxIter; it++) {
    const next: Record<string, S> = { ...profile };
    let moved = 0;
    for (const id of players) {
      next[id] = mix(profile[id], respond(id, profile), opts.damping);
      moved = Math.max(moved, opts.distance(profile[id], next[id]));
    }
    profile = next;
    if (moved <= opts.tol) return { profile, iterations: it, converged: true };
  }
  return { profile, iterations: opts.maxIter, converged: false };
}

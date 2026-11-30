// Local-level Kalman filter: the belief about an unobserved level drifts by variance q each step and is observed with
// noise variance r. Firms use it to recognise a slowdown gradually (spec §8.4 expectations).
export interface Belief { mean: number; variance: number }

export function kalmanStep(state: Belief, observation: number, q: number, r: number): Belief {
  const prior = state.variance + q;
  const gain = prior / (prior + r);
  return { mean: state.mean + gain * (observation - state.mean), variance: (1 - gain) * prior };
}

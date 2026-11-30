// Prospect theory value function (Tversky & Kahneman 1992): concave for gains, convex and steeper for losses.
export interface ProspectParams { alpha: number; beta: number; lossAversion: number }

export const TK1992: ProspectParams = { alpha: 0.88, beta: 0.88, lossAversion: 2.25 };

export function prospectValue(x: number, p: ProspectParams = TK1992): number {
  if (!Number.isFinite(x)) return x > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
  return x >= 0 ? x ** p.alpha : -p.lossAversion * (-x) ** p.beta;
}

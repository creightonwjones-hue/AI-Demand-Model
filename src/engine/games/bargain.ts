// Nash bargaining solution (Nash 1950; asymmetric form): each side gets its walk-away value plus its power share of
// the gains over both walk-away values. No deal when the surplus does not beat them.
export function nashBargain(surplus: number, outsideA: number, outsideB: number, powerA: number): { a: number; b: number; agree: boolean } {
  const gain = surplus - outsideA - outsideB;
  if (!(gain > 0)) return { a: outsideA, b: outsideB, agree: false };
  const a = outsideA + Math.min(1, Math.max(0, powerA)) * gain;
  return { a, b: surplus - a, agree: true };
}

// Import-free names for data-centre politics, shared by the engine and the canvas (politics design 2026-12-19 §9).
export const STATE_NAMES: Record<string, string> = { AZ: 'Arizona', CA: 'California', GA: 'Georgia', IA: 'Iowa', IL: 'Illinois',
  NE: 'Nebraska', OH: 'Ohio', OR: 'Oregon', PA: 'Pennsylvania', TN: 'Tennessee', TX: 'Texas', VA: 'Virginia', WA: 'Washington', WI: 'Wisconsin' };
/** A policy in words: "a pause on new data-centre permits". */
export const POLICY_WORDS: Record<string, string> = { nothing: 'no special data-centre rules', conditions: 'conditions on new data centres',
  pause: 'a pause on new data-centre permits', loosen: 'looser rules and tax breaks for data centres', 'grid-cost': 'data centres paying their grid costs',
  permitting: 'faster permits', preempt: 'federal override of state limits' };
/** A policy as it follows a state's name: "Texas pause on new permits". */
export const POLICY_SHORT: Record<string, string> = { nothing: 'no special rules', conditions: 'conditions on new data centres',
  pause: 'pause on new permits', loosen: 'looser rules and tax breaks', 'grid-cost': 'grid-cost rule', permitting: 'faster permits', preempt: 'override of state limits' };
/** Display name of a politics player id (`us-congress`, `state-TX`); undefined for any other id. */
export function politicsName(id: string): string | undefined {
  if (id === 'us-congress') return 'Congress';
  const m = /^state-([A-Z]{2})$/.exec(id);
  return m ? STATE_NAMES[m[1]] ?? m[1] : undefined;
}
/** The decision-part labels the canvas shows for politics players. */
export const POLITICS_PARTS: [string, string][] = [['lean', 'Party lean'], ['voters', 'Voter pressure'], ['jobs', 'Jobs and tax revenue'],
  ['competition', 'Losing projects to other states'], ['diffusion', 'Neighbours’ policies'], ['statusQuo', 'Keeping the current policy'], ['vetoRisk', 'Chance of a veto']];

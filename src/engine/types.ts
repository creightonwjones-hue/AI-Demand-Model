// Single source of truth for engine types (phases 2-7). All money is nominal USD per quarter unless a name says otherwise.
import type { QuarterKey } from '../data/schema';
import type { GameNode } from './games/tree';

/** The quarterly time axis every path and result is indexed by. */
export interface Grid {
  quarters: QuarterKey[];
  /** Position of a quarter on the grid; throws if outside it. */
  idx(q: QuarterKey): number;
}

export type ConditionId =
  | 'aiSpend' | 'tokenPrice' | 'priceElasticity' | 'creditSpread' | 'riskFree' | 'gpuResale'
  | 'gpuRental' | 'powerGw' | 'exportRegime' | 'equitySentiment' | 'physicalAiGrowth' | 'labourSubstitution'
  | 'transformerLeadWeeks' | 'dcOppositionUsd';

/** One external condition over the grid, with where each value came from and an uncertainty band. */
export interface ConditionPath {
  id: ConditionId;
  unit: string;
  values: number[]; // one per grid quarter
  /** powerGw only: the path forecasts what gets built, so it can limit AI chips (politics/capacity.ts): the grid quarter it starts
   *  in (nothing is known about building before it) and the lowest and highest forecast. */
  buildForecast?: { from: number; low: number[]; high: number[] };
  origin: ('history' | 'default' | 'user')[];
  low: number[];
  high: number[];
  rangeSource: string;
  /**
   * First grid quarter with real data known at asOf; undefined when the condition has no history. Quarters before it
   * are origin 'default' (they hold the first observed value) and rangeSource then says so as an Assumption.
   */
  firstHistory?: QuarterKey;
  /** Plain-language caveats: partial or spliced history, quarters filled by the model, placeholders. */
  notes?: string;
}

export type Conditions = Record<ConditionId, ConditionPath>;

/** A tunable number from config/engine-params.json. */
export interface ParamValue {
  value: number;
  unit: string;
  description: string;
  source: string;
  min?: number;
  max?: number;
}

export type EngineParams = Record<string, ParamValue>;

export type FlowKind =
  | 'customer-spend' | 'compute-rent' | 'chip-purchase' | 'memory-purchase' | 'foundry' | 'lithography'
  | 'buildings-capex' | 'equity' | 'loan-draw' | 'interest' | 'principal' | 'guarantee-payment' | 'operating-cost'
  | 'gpu-sale' // a buyer pays a distressed owner for used GPUs (the GPUs change hands)
  | 'core-business-cash'; // a hyperscaler's non-AI operating cash flow (net of non-AI capex), from the rest of the economy

/** Money moving between two entities in one quarter. */
export interface Flow {
  quarter: QuarterKey;
  from: string;
  to: string;
  amountUsd: number;
  kind: FlowKind;
  dealId?: string;
  label: string; // short line title for the canvas, e.g. "Buys GPUs"
}

/** Minsky financing stance: hedge (cash covers debt service), speculative (covers interest only), ponzi (neither). */
export type Minsky = 'hedge' | 'speculative' | 'ponzi';

export interface EntityQuarter {
  quarter: QuarterKey;
  revenue: number;
  operatingCost: number;
  capex: number;
  operatingCashFlow: number;
  netIncome: number;
  cash: number;
  debt: number;
  equityRaised: number;
  minsky: Minsky;
  defaulted: boolean;
  modelled: boolean; // false when the value is the actual (history)
}

export interface NvidiaQuarter {
  quarter: QuarterKey;
  revenue: number;
  dataCenter: number;
  hyperscale: number;
  aiCloudsEnterprise: number;
  edge: number;
  physicalAi: number;
  grossMargin: number;
  netIncome: number;
  eps: number;
  unitsShipped: number;
  supplyShortfallUnits: number;
  customerFinancedShare: number;
}

export interface EngineEvent {
  quarter: QuarterKey;
  entityId: string;
  kind: 'default' | 'minsky-change' | 'supply-bound' | 'contract-missed' | 'equity-raise' | 'loan-draw' | 'asset-sale' | 'stranded'
    | 'capex-turn' | 'capex-reaccelerate' | 'policy-change' | 'local-block' | 'local-delay' | 'fire-sale' | 'write-down';
  reason: string; // one plain-language line
}

/** Outside figures the baseline is compared with, as known at the baseline's asOf. */
export interface BaselineComparisons {
  /** NVIDIA revenue consensus mean (Yahoo) by fiscal year. */
  nvidiaRevenueConsensus: { fy: number; usd: number }[];
  /** Sum of the four cash-funded hyperscalers' capex guidance (midpoint of ranges) by calendar year. */
  capexGuidance: { year: number; usd: number }[];
  /** Share of hyperscaler capex the model treats as AI (to gross modelled AI capex up to total capex). */
  aiCapexShare: number;
  /** Analysts' expected growth of the four firms' combined capex by calendar year (a check, never fitted). */
  capexConsensusGrowth?: { year: number; growth: number }[];
  /** The baseline under each demand case (demand-cases.ts). */
  demandCases?: DemandCaseResult[];
  /** What-ifs: an AI lab fails and shrinks, is bought or closes (lab-ending-cases.ts). */
  labEndings?: LabEndingResult[];
  /** Checks on Gemini's estimated sales and on steady lab shares (lab-share-cases.ts). */
  labShareCases?: LabShareResult[];
  /** How much rests on NVIDIA's prices (price-cases.ts). */
  priceCases?: PriceCaseResult[];
  /** How much rests on local bans and cancellations (ban-cases.ts). */
  banCases?: BanCaseResult[];
  powerCases?: PowerCaseResult[];
}

export interface BanOutcome { totalUsd: number; mostHeldGw: number }
export interface BanCaseResult { demand: 'slow' | 'medium' | 'fast'; none: BanOutcome; now: BanOutcome; spread: BanOutcome; pause: BanOutcome }

export interface PriceOutcome { lastFyUsd: number; lowestMargin: number }
export interface PriceCaseResult { demand: 'slow' | 'medium' | 'fast'; fixed: PriceOutcome; used: PriceOutcome; steep: PriceOutcome }

export interface LabShareResult { id: 'leader-keeps-winning' | 'gemini-low' | 'gemini-high'; nvidiaFy: { fy: number; usd: number }[] }

export interface LabEndingResult {
  lab: string;
  ending: import('./lab-endings').LabEnding;
  quarter: QuarterKey;
  nvidiaFy: { fy: number; usd: number }[];
  /** NVIDIA revenue in the last fiscal year if less or more of the lab's lost spending never comes back. */
  lastFyIfLost: { low: number; high: number };
}

export interface DemandCaseResult {
  id: 'slow' | 'medium' | 'fast';
  nvidiaFy: { fy: number; usd: number }[];
  /** AI-lab revenue, USD a year, in the last quarter. */
  aiSpendAtEnd: number;
  defaults: { entityId: string; quarter: QuarterKey }[];
  /** NVIDIA revenue in the last fiscal year if the AI-lab sales starting point is lower or higher (start-cases.ts). */
  lastFyIfStart?: { low?: number; high?: number };
}

/** data/build/engine-baseline.json */
export type EngineBaseline = RunResult & { overfitWarning: boolean; comparisons: BaselineComparisons; warnings?: string[] };

/** Which mini game a decision was solved with (spec §8.4); sets how the decision view draws it. */
export type GameKind = 'payoff-table' | 'game-tree' | 'bargaining' | 'repeated' | 'cutoff' | 'policy';

/** One option a player weighed: its total utility, the parts that make it up, and its quantal probability. */
export interface DecisionOption { label: string; utility: number; parts: Record<string, number>; prob: number }

/** One decision a player took in one quarter, with everything the decision view needs (spec §8.4 decision view). */
export interface DecisionRecord {
  quarter: QuarterKey;
  playerId: string;
  game: GameKind;
  question: string;
  options: DecisionOption[];
  /** Index into options of the most likely choice (the one One path takes). */
  chosen: number;
  reason: string;
  table?: { rowLabel: string; colLabels: string[]; rows: { label: string; cells: number[] }[]; chosen: [number, number] };
  tree?: GameNode;
  /** Share of the decision each theory term carried. */
  theories?: Record<string, number>;
  /** The options were tied or some had no finite value; the reason says which. */
  degenerate?: true;
}

/** config/theories.json: whether players decide by games or by the phase 2 rules, and each theory's switch. */
export interface Theories {
  decisionsMode: 'games' | 'rules';
  theories: Record<string, { enabled: boolean; where: string; note: string }>;
}

export interface RunResult {
  grid: Grid;
  flows: Flow[];
  entities: Record<string, EntityQuarter[]>;
  nvidia: NvidiaQuarter[];
  events: EngineEvent[];
  /** Every strategic decision (empty in rules mode). */
  decisions: DecisionRecord[];
  invariantErrors: string[];
  asOf: string;
  start: QuarterKey;
  /** Games mode only (Step A): each cloud's power by forecast quarter. */
  power?: Record<string, PowerQuarter[]>;
  /** Games mode only: data-centre politics by forecast quarter. */
  politics?: PoliticsQuarter[];
}

/** Data-centre politics in a forecast quarter (politics design 2026-12-19 §9): each state's and the federal policy, the
 *  state's local block-or-delay chance this quarter, and each firm's planned MW by state (largest first). */
export interface PoliticsQuarter {
  /** World data-centre power held back by US opposition, GW (politics/capacity.ts). */
  heldGw?: number;
  quarter: QuarterKey;
  federal: { policy: string; since: QuarterKey };
  states: Record<string, { policy: string; since: QuarterKey; localChance: number }>;
  firms: Record<string, { state: string; mw: number }[]>;
}

/** A cloud's power in a forecast quarter (Step A). */
export interface PowerQuarter {
  quarter: QuarterKey;
  /** Energised plus contracted or requested (pipeline), MW. */
  contractedMw: number;
  energisedMw: number;
  /** Accelerators without energised power. */
  strandedUnits: number;
}

/** NVIDIA revenue by fiscal year under one demand case and each forecast of new data-centre power. */
export interface PowerCaseResult { demand: 'slow' | 'medium' | 'fast'; low: number[]; main: number[]; high: number[]; none: number[] }

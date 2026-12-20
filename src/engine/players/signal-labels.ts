// The seven warning signs of getting caught out (restraint design 2026-12-19 §5.4) and their names in words. No imports,
// so the page can label them without pulling engine code into its bundle.
export type Signal = 'capexOcf' | 'deprLoad' | 'powerBacklog' | 'transformer' | 'opposition' | 'idle' | 'investor';
export const SIGNALS: readonly Signal[] = ['capexOcf', 'deprLoad', 'powerBacklog', 'transformer', 'opposition', 'idle', 'investor'];
export const SIGNAL_LABEL: Record<Signal, string> = {
  capexOcf: 'capex against cash flow', deprLoad: 'depreciation load', powerBacklog: 'GPUs waiting for power',
  transformer: 'transformer lead time', opposition: 'politics and local opposition', idle: 'idle capacity', investor: 'investor reaction',
};

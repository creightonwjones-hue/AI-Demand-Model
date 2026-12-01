// Phase 4 theory ablation and backtest gate (plan Task 15). Each finance/economics theory is a switchable term; it is
// kept only if switching it off makes the validation-slice (2025Q3–Q4) error worse by at least ABLATION_MIN_GAIN points.
// The 2026 quarters are left for the gate, so the gate's error is a true held-out figure. After
// calibration and ablation, games mode must beat the naive, drift and exponential-smoothing benchmarks on NVIDIA
// revenue, NVIDIA Data Center and hyperscaler capex; otherwise the model stays on the phase 2 rules.
import type { QuarterKey } from '../data/schema';
import type { BuildData } from './asof';
import { rollingBacktest, type BacktestReport, type BacktestTarget } from './backtest';
import { ALL_ORIGINS, objective, validationRows } from './calibrate';
import type { EngineParams, Theories } from './types';

export const ABLATION_MIN_GAIN = 0.5; // percentage points of held-out MAPE
export const GATE_TARGETS: BacktestTarget[] = ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex'];

export interface AblationRow { theory: string; validationWith: number; validationWithout: number; kept: boolean }

export function ablate(build: BuildData, params: EngineParams, theories: Theories, origins: QuarterKey[] = ALL_ORIGINS): AblationRow[] {
  const score = (th: Theories) => objective(validationRows(rollingBacktest(build, params, origins, th).rows));
  const withAll = score(theories);
  return Object.keys(theories.theories).map(name => {
    const without = score({ ...theories, theories: { ...theories.theories, [name]: { ...theories.theories[name], enabled: false } } });
    return { theory: name, validationWith: withAll, validationWithout: without, kept: without - withAll >= ABLATION_MIN_GAIN };
  });
}

export function backtestGate(summary: BacktestReport['summary']): { pass: boolean; failing: BacktestTarget[] } {
  const failing = GATE_TARGETS.filter(t => !summary[t]?.beatsAllBenchmarks);
  return { pass: failing.length === 0, failing };
}

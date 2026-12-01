// Phase 4 theory ablation and backtest gate (plan Task 15). Each finance/economics theory is a switchable term; it is
// kept only if switching it off makes the held-out (2026) error worse by at least ABLATION_MIN_GAIN points. After
// calibration and ablation, games mode must beat the naive, drift and exponential-smoothing benchmarks on NVIDIA
// revenue, NVIDIA Data Center and hyperscaler capex; otherwise the model stays on the phase 2 rules.
import type { QuarterKey } from '../data/schema';
import type { BuildData } from './asof';
import { rollingBacktest, type BacktestReport, type BacktestTarget } from './backtest';
import { ALL_ORIGINS, holdoutRows, objective } from './calibrate';
import type { EngineParams, Theories } from './types';

export const ABLATION_MIN_GAIN = 0.5; // percentage points of held-out MAPE
export const GATE_TARGETS: BacktestTarget[] = ['nvidiaRevenue', 'nvidiaDataCenter', 'hyperscalerCapex'];

export interface AblationRow { theory: string; heldOutWith: number; heldOutWithout: number; kept: boolean }

export function ablate(build: BuildData, params: EngineParams, theories: Theories, origins: QuarterKey[] = ALL_ORIGINS): AblationRow[] {
  const heldOut = (th: Theories) => objective(holdoutRows(rollingBacktest(build, params, origins, th).rows));
  const withAll = heldOut(theories);
  return Object.keys(theories.theories).map(name => {
    const without = heldOut({ ...theories, theories: { ...theories.theories, [name]: { ...theories.theories[name], enabled: false } } });
    return { theory: name, heldOutWith: withAll, heldOutWithout: without, kept: without - withAll >= ABLATION_MIN_GAIN };
  });
}

export function backtestGate(summary: BacktestReport['summary']): { pass: boolean; failing: BacktestTarget[] } {
  const failing = GATE_TARGETS.filter(t => !summary[t]?.beatsAllBenchmarks);
  return { pass: failing.length === 0, failing };
}

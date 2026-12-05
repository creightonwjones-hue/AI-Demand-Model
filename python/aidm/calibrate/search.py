"""Calibration searches over engine parameters, scored on the rolling backtest (port of src/engine/calibrate.ts)."""
from __future__ import annotations

import itertools
import json
import math
from pathlib import Path

from ..backtest.report import rolling_report
from ..backtest.scoring import ALL_ORIGINS, decision_fit_rows, fit_rows, holdout_rows, objective
from ..engine import Engine

ROOT = Path(__file__).resolve().parents[3]
# Multipliers of a parameter's current value tried by the decision calibration (clipped to its min/max).
FACTORS = {3: [0.5, 1, 2], 5: [0.5, 0.75, 1, 1.5, 2]}


def load_params() -> dict:
    return json.loads((ROOT / "config" / "engine-params.json").read_text())


def _check(params: dict, keys) -> None:
    for k in keys:
        if k not in params:
            raise KeyError(f"unknown param: {k}")


def _with(params: dict, values: dict[str, float]) -> dict:
    out = dict(params)
    for k, v in values.items():
        out[k] = {**params[k], "value": v}
    return out


def score(engine: Engine, params: dict, origins: list[str], theories: dict | None) -> list[dict]:
    """Backtest rows for a full parameter set (every value is sent, so the result never depends on the file the
    engine loaded)."""
    over = {k: v["value"] for k, v in params.items()}
    return rolling_report(engine.backtest_paths(origins, theories, over))["rows"]


def calibrate_grid(engine: Engine, params: dict, grid: dict[str, list[float]]) -> dict:
    """Exhaustive grid search (rules mode) fitted on 2023–2025 target quarters, held-out error on 2026."""
    keys = list(grid)
    _check(params, keys)
    lo = lambda k: params[k].get("min", -math.inf)
    hi = lambda k: params[k].get("max", math.inf)
    allowed = [[v for v in grid.get(k, []) if lo(k) <= v <= hi(k)] or [params[k]["value"]] for k in keys]
    combos = [dict(zip(keys, c)) for c in itertools.product(*allowed)]
    best, best_fit, best_holdout = params, math.inf, math.nan
    for c in combos:
        p = _with(params, c)
        rows = score(engine, p, ALL_ORIGINS, None)
        fit = objective(fit_rows(rows))
        if fit < best_fit:
            best, best_fit, best_holdout = p, fit, objective(holdout_rows(rows))
    return {"best": best, "fitMape": best_fit, "holdoutMape": best_holdout, "tried": len(combos)}


def calibrate_decisions(engine: Engine, params: dict, keys: list[str], theories: dict, points: int, sweeps: int,
                        origins: list[str] | None = None) -> dict:
    """Coordinate search: one parameter at a time over a `points`-point grid around its current value inside its
    min/max (an even grid over the bounds when the value is 0), keeping strict improvements in fit error, for `sweeps`
    passes. Games-mode rolling backtest; fit on target quarters to 2025Q2, held-out error on 2026."""
    _check(params, keys)
    origins = origins or ALL_ORIGINS
    best = params
    best_fit = objective(decision_fit_rows(score(engine, params, origins, theories)))
    tried = 0
    for _ in range(sweeps):
        for k in keys:
            value, lo, hi = best[k]["value"], best[k].get("min", -math.inf), best[k].get("max", math.inf)
            if value != 0:
                raw = [value * f for f in FACTORS.get(points, FACTORS[5])]
            else:
                raw = [lo + (hi - lo) * i / max(1, points - 1) if math.isfinite(lo) and math.isfinite(hi) else i
                       for i in range(points)]
            for v in [min(hi, max(lo, x)) for x in raw]:
                tried += 1
                p = _with(best, {k: v})
                fit = objective(decision_fit_rows(score(engine, p, origins, theories)))
                if fit < best_fit:
                    best, best_fit = p, fit
    holdout = objective(holdout_rows(score(engine, best, origins, theories)))
    return {"best": best, "fitMape": best_fit, "holdoutMape": holdout, "tried": tried}

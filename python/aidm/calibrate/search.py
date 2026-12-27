"""Calibration searches over engine parameters, scored on the rolling backtest (port of src/engine/calibrate.ts)."""
from __future__ import annotations

import itertools
import json
import math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ..backtest.report import rolling_report
from ..backtest.scoring import ALL_ORIGINS, decision_fit_rows, fit_rows, holdout_rows, objective, weighted_objective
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


def with_values(params: dict, values: dict[str, float]) -> dict:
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
        p = with_values(params, c)
        rows = score(engine, p, ALL_ORIGINS, None)
        fit = objective(fit_rows(rows))
        if fit < best_fit:
            best, best_fit, best_holdout = p, fit, objective(holdout_rows(rows))
    return {"best": best, "fitMape": best_fit, "holdoutMape": best_holdout, "tried": len(combos)}


CAUTION_FIRMS = ["Microsoft", "Alphabet", "Amazon", "Meta"]


def shrink_penalty(params: dict) -> float:
    """Per-firm caution settings pulled toward the shared weight (restraint design §6): shrinkWeight × Σ_firm
    ln(cautionScale<Firm>)², in percentage points of fit error."""
    return params["shrinkWeight"]["value"] * sum(math.log(params[f"cautionScale{f}"]["value"]) ** 2 for f in CAUTION_FIRMS)


def restraint_fit(rows: list[dict], params: dict) -> float:
    """The calibration objective: recency-weighted fit error to 2025Q2 plus the shrinkage penalty."""
    return weighted_objective(decision_fit_rows(rows)) + shrink_penalty(params)


def start_params(params: dict, reference: dict, keys: list[str]) -> dict:
    """The all-on calibration's start (restraint design §6): the decision settings from the frozen reference
    (config/engine-params-reference.json), every other value as it is now — so re-running ablation repeats itself."""
    return with_values(params, {k: reference[k]["value"] for k in keys})


def calibrate_decisions(engine: Engine, params: dict, keys: list[str], theories: dict, points: int, sweeps: int,
                        origins: list[str] | None = None, fit_fn=None, accept=None, pool: list | None = None) -> dict:
    """Coordinate search: one parameter at a time over a `points`-point grid around its current value inside its
    min/max (an even grid over the bounds when the value is 0), keeping strict improvements in fit error, for `sweeps`
    passes. Games-mode rolling backtest; fit on target quarters to 2025Q2, held-out error on 2026.
    `fit_fn(rows, params)` replaces the plain fit error (restraint_fit in ablation runs); `accept(params)` rejects a
    candidate before it is scored (the bust check, one call per candidate). `pool` ([(engine, accept)]) tries one
    parameter's candidates side by side; they differ only in that parameter, so the result is the same."""
    _check(params, keys)
    origins = origins or ALL_ORIGINS
    fit_of = fit_fn or (lambda rows, _p: objective(decision_fit_rows(rows)))
    best = params
    # A start that fails the check is replaced by the first accepted candidate, whatever its fit.
    start_rejected = accept is not None and not accept(params)
    best_fit = math.inf if start_rejected else fit_of(score(engine, params, origins, theories), params)
    tried = rejected = 0
    workers = pool or [(engine, accept)]

    def one(worker, p: dict) -> float | None:
        eng, ok = worker
        return None if ok is not None and not ok(p) else fit_of(score(eng, p, origins, theories), p)

    def evaluate(ps: list[dict]) -> list[float | None]:
        # Each worker takes every n-th candidate, so no engine ever serves two requests at once.
        n = min(len(workers), len(ps))
        with ThreadPoolExecutor(n) as ex:
            parts = list(ex.map(lambda w: [one(workers[w], p) for p in ps[w::n]], range(n)))
        return [parts[i % n][i // n] for i in range(len(ps))]

    for _ in range(sweeps):
        for k in keys:
            value, lo, hi = best[k]["value"], best[k].get("min", -math.inf), best[k].get("max", math.inf)
            if value != 0:
                raw = [value * f for f in FACTORS.get(points, FACTORS[5])]
            else:
                raw = [lo + (hi - lo) * i / max(1, points - 1) if math.isfinite(lo) and math.isfinite(hi) else i
                       for i in range(points)]
            candidates = [with_values(best, {k: min(hi, max(lo, x))}) for x in raw]
            for p, fit in zip(candidates, evaluate(candidates)):
                tried += 1
                if fit is None:
                    rejected += 1
                    continue
                if fit < best_fit:
                    best, best_fit = p, fit
    holdout = objective(holdout_rows(score(engine, best, origins, theories)))
    return {"best": best, "fitMape": best_fit, "holdoutMape": holdout, "tried": tried, "rejected": rejected,
            "startRejected": start_rejected}


def theories_on(theories: dict) -> list[str]:
    return sorted(k for k, v in theories["theories"].items() if v["enabled"])


def refit_on_kept(engine: Engine, params: dict, theories: dict, keys: list[str], points: int = 5, sweeps: int = 2,
                  origins: list[str] | None = None, posterior: dict | None = None, fit_fn=None, accept=None) -> dict:
    """Refit the decision settings on the theories kept by ablation (they were fitted with every theory on).

    Starts from whichever fits better on the fit quarters: the current values, or the best particle of `posterior`
    (config/engine-param-posterior.json) when it was calibrated on exactly these theories; then the coordinate search.
    """
    origins = origins or ALL_ORIGINS
    fit_of = fit_fn or (lambda rows, _p: objective(decision_fit_rows(rows)))
    fit = lambda p: fit_of(score(engine, p, origins, theories), p)
    starts = {"current": params}
    if posterior and posterior.get("theoriesOn") == theories_on(theories) and posterior.get("particles"):
        best = min(posterior["particles"], key=lambda x: x["distance"])
        starts["posterior"] = with_values(params, {k: v for k, v in best["values"].items() if k in params})
    start_fits = {name: fit(p) for name, p in starts.items()}
    start = min(start_fits, key=lambda name: (start_fits[name], name != "current"))  # a tie keeps the current values
    res = calibrate_decisions(engine, starts[start], keys, theories, points, sweeps, origins, fit_fn, accept)
    return {**res, "start": start, "startFits": start_fits, "tried": res["tried"] + len(starts)}


def bust_accept(engine: Engine, as_of: str, start: str, ranges: dict, theories: dict | None = None):
    """The bust constraint (restraint design §6): a candidate is kept only if, with every warning sign at bust level,
    the four hyperscalers' capex path falls like the telecom and shale busts (calibrate/busts.py)."""
    from .busts import bust_check

    def accept(params: dict) -> bool:
        path = engine.bust_path(as_of, start, {k: v["value"] for k, v in params.items()}, theories=theories)
        return bust_check(path["capex"], ranges)["ok"]
    return accept

"""Condition estimates from history (port of src/engine/conditions.ts): the quarterly volatility behind a hold-last
condition's range, and the starting growth of a trend-decay condition's default path. Points are
[quarter number, value, source id]; a change of source (a splice) is never measured as a move.

Step P upgrade 4 (plan 2026-12-06-step-p-upgrade4-condition-ranges.md): a hold-last condition with long enough history
also gets a range from the past errors of holding the last value (`errorBand`), used only when a real-time replay of
its own history scores it better than the random-walk range (`rangeCheck`)."""
from __future__ import annotations

import math
from statistics import NormalDist

import numpy as np

H_MAX = 36  # longest horizon measured (the default grid is 36 quarters)
MIN_ERRORS = 20  # fewest past errors for a horizon's quantiles
MIN_TRAIN = 60  # quarters of history before a replay origin
MIN_REPLAY = 20  # fewest replay origins for a range check
EVAL_H = [1, 2, 4, 8, 12, 16]  # replay horizons


def sigma(points: list[list], mode: str, last_q: int, lookback: int) -> float | None:
    """Root mean square of the per-quarter moves (log or level) over the lookback window ending at last_q, each
    divided by the square root of its gap (random walk); None with no move to measure."""
    val = {p[0]: p[1] for p in points}
    src = {p[0]: p[2] for p in points}
    qs = sorted(q for q in val if last_q - lookback < q <= last_q)
    steps = []
    for a, b in zip(qs, qs[1:]):
        if src[a] != src[b]:
            continue
        d = math.log(val[b] / val[a]) if mode == "log" else val[b] - val[a]
        steps.append(d / math.sqrt(b - a))
    if not steps:
        return None
    acc = 0.0
    for d in steps:
        acc += d * d
    return math.sqrt(acc / len(steps))


def start_growth(points: list[list], last_q: int, lookback: int, growth_series_last: float | None, long_run_log_growth: float) -> float:
    return growth_estimate(points, last_q, lookback, growth_series_last, long_run_log_growth)["growth"]


def estimate(inputs: dict, k: float) -> dict:
    """The estimate for one condition's inputs from the engine (condition_inputs); `k` is holdLastRangeK (the range's
    half-width in standard deviations, which sets its coverage)."""
    if inputs["method"] == "hold-last":
        pts, mode, last_q, look = inputs["points"], inputs["volMode"], inputs["lastQ"], inputs["lookback"]
        out: dict = {"sigma": sigma(pts, mode, last_q, look)}
        check = range_check(pts, mode, last_q, look, k)
        if check is not None:
            out["rangeCheck"] = check
            if check["errors"] < check["randomWalk"]:
                lo, hi = error_band(pts, mode, last_q, k)
                out["errorBand"] = {"lo": lo, "hi": hi, "origins": _origins(pts, last_q)}
        return out
    return growth_estimate(inputs["points"], inputs["lastQ"], inputs["lookback"], inputs["growthSeriesLast"], inputs["longRunLogGrowth"])


def growth_estimate(points: list[list], last_q: int, lookback: int, growth_series_last: float | None, long_run_log_growth: float) -> dict:
    """Mean log growth per quarter over the latest `lookback` same-source steps; else the growth series' latest annual
    percentage; else the long-run rate. `basis` and `steps` say which (the engine writes them into the notes)."""
    val = {p[0]: p[1] for p in points}
    src = {p[0]: p[2] for p in points}
    qs = sorted(q for q in val if q <= last_q)
    steps = []
    k = len(qs) - 1
    while k > 0 and len(steps) < lookback:
        if src[qs[k]] == src[qs[k - 1]]:
            steps.append(math.log(val[qs[k]] / val[qs[k - 1]]) / (qs[k] - qs[k - 1]))
        k -= 1
    if steps:
        total = 0.0
        for x in steps:
            total += x
        return {"growth": total / len(steps), "basis": "history", "steps": len(steps)}
    if growth_series_last is not None:
        return {"growth": math.log(1 + growth_series_last / 100) / 4, "basis": "series"}
    return {"growth": long_run_log_growth, "basis": "long-run"}


def _known(points: list[list], mode: str, last_q: int) -> tuple[dict, dict]:
    val = {p[0]: (math.log(p[1]) if mode == "log" else float(p[1])) for p in points if p[0] <= last_q}
    src = {p[0]: p[2] for p in points if p[0] <= last_q}
    return val, src


def _errors(val: dict, src: dict, h: int, upto: int) -> np.ndarray:
    """Errors of holding the last value h quarters ahead, from every origin whose outcome is known by `upto`."""
    return np.array([val[q + h] - val[q] for q in sorted(val) if q + h <= upto and q + h in val and src[q] == src[q + h]])


def _tails(errs: np.ndarray, level: float) -> tuple[float, float]:
    return min(0.0, float(np.quantile(errs, 1 - level))), max(0.0, float(np.quantile(errs, level)))


def _origins(points: list[list], last_q: int) -> int:
    return sum(1 for p in points if p[0] < last_q)


def error_band(points: list[list], mode: str, last_q: int, k: float) -> tuple[list[float], list[float]]:
    """Lower and upper tails (log or level, per horizon 1..H_MAX) of the errors of holding the last value, cut at the
    quantiles of the same coverage as a ±k standard-deviation normal band. Each tail includes 0 (the path lies inside)
    and never narrows with the horizon; beyond the longest horizon with MIN_ERRORS errors it grows with √h."""
    val, src = _known(points, mode, last_q)
    level = NormalDist().cdf(k)
    lo: list[float] = []
    hi: list[float] = []
    for h in range(1, H_MAX + 1):
        errs = _errors(val, src, h, last_q)
        if len(errs) >= MIN_ERRORS:
            a, b = _tails(errs, level)
        elif lo:
            r = math.sqrt(h / len_measured)
            a, b = lo_m * r, hi_m * r
        else:
            return [], []
        if lo:
            a, b = min(a, lo[-1]), max(b, hi[-1])
        if len(errs) >= MIN_ERRORS:
            len_measured, lo_m, hi_m = h, a, b
        lo.append(a)
        hi.append(b)
    return lo, hi


def _interval_score(lo: float, hi: float, y: float, alpha: float) -> float:
    return (hi - lo) + (2 / alpha) * max(0.0, lo - y) + (2 / alpha) * max(0.0, y - hi)


def range_check(points: list[list], mode: str, last_q: int, lookback: int, k: float) -> dict | None:
    """Real-time replay inside the history known at last_q: at each origin with MIN_TRAIN quarters before it, both
    ranges are built from data known then and scored (interval score at the range's coverage) on what happened at
    EVAL_H horizons. Returns the mean score of each (per-horizon means, averaged) and the number of origins; None with
    fewer than MIN_REPLAY origins."""
    val, src = _known(points, mode, last_q)
    qs = sorted(val)
    if not qs:
        return None
    level = NormalDist().cdf(k)
    alpha = 2 * (1 - level)
    origins = [t for t in qs if t - qs[0] >= MIN_TRAIN and t + 1 <= last_q]
    if len(origins) < MIN_REPLAY:
        return None
    rw: dict[int, list[float]] = {h: [] for h in EVAL_H}
    em: dict[int, list[float]] = {h: [] for h in EVAL_H}
    for t in origins:
        s = sigma(points, mode, t, lookback)
        if not s:
            continue
        for h in EVAL_H:
            if t + h > last_q or t + h not in val or src[t] != src[t + h]:
                continue
            errs = _errors(val, src, h, t)
            if len(errs) < MIN_ERRORS:
                continue
            y = val[t + h] - val[t]
            w = k * s * math.sqrt(h)
            rw[h].append(_interval_score(-w, w, y, alpha))
            em[h].append(_interval_score(*_tails(errs, level), y, alpha))
    hs = [h for h in EVAL_H if rw[h]]
    if not hs or len(rw[1]) < MIN_REPLAY:
        return None
    return {"randomWalk": sum(sum(rw[h]) / len(rw[h]) for h in hs) / len(hs),
            "errors": sum(sum(em[h]) / len(em[h]) for h in hs) / len(hs), "origins": len(rw[1])}

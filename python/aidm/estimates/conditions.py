"""Condition estimates from history (port of src/engine/conditions.ts): the quarterly volatility behind a hold-last
condition's range, and the starting growth of a trend-decay condition's default path. Points are
[quarter number, value, source id]; a change of source (a splice) is never measured as a move."""
from __future__ import annotations

import math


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


def estimate(inputs: dict) -> dict:
    """The estimate for one condition's inputs from the engine (condition_inputs)."""
    if inputs["method"] == "hold-last":
        return {"sigma": sigma(inputs["points"], inputs["volMode"], inputs["lastQ"], inputs["lookback"])}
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

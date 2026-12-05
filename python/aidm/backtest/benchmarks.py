"""Forecast benchmarks the model must beat (main design §13): naive, drift and Holt's exponential smoothing."""
from __future__ import annotations

from collections.abc import Sequence


def naive(hist: Sequence[float]) -> float:
    """The last known value, held."""
    return hist[-1]


def drift_step(hist: Sequence[float]) -> float:
    """Average change per quarter over the last five known values (0 with one value)."""
    back = list(hist[-5:])
    return (back[-1] - back[0]) / (len(back) - 1) if len(back) > 1 else 0.0


def ets(ys: Sequence[float], h: int) -> list[float]:
    """Holt's linear exponential smoothing; α and β fitted on `ys` only by grid search on one-step squared error.

    Port of the TypeScript: the same grid (α from 0.1, β from 0.05, steps of 0.05 accumulated the same way, up to
    0.951), the same loop order and the same strict-improvement rule, so results match to the last bit.
    """
    if len(ys) == 0:
        return [0.0] * h
    if len(ys) == 1:
        return [float(ys[0])] * h
    best_sse, best_level, best_trend = float("inf"), ys[-1], 0.0
    a = 0.1
    while a <= 0.951:
        b = 0.05
        while b <= 0.951:
            level, trend, sse = ys[0], ys[1] - ys[0], 0.0
            for t in range(1, len(ys)):
                e = ys[t] - (level + trend)
                sse += e * e
                prev = level
                level = a * ys[t] + (1 - a) * (level + trend)
                trend = b * (level - prev) + (1 - b) * trend
            if sse < best_sse:
                best_sse, best_level, best_trend = sse, level, trend
            b += 0.05
        a += 0.05
    return [best_level + (k + 1) * best_trend for k in range(h)]

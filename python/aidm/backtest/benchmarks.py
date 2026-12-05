"""Forecast benchmarks the model must beat (main design §13): naive, drift, Holt's exponential smoothing (grid search),
damped exponential smoothing and ARIMA (statsmodels; Step P upgrade 1, plan 2026-12-05-step-p-upgrade1-benchmarks.md)."""
from __future__ import annotations

import math
import warnings
from collections.abc import Sequence
from functools import lru_cache

import numpy as np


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


MIN_DAMPED = 4  # fewer quarters than this: the damped fit is not attempted (Holt instead)
ARIMA_ORDERS = [(p, d, q) for d in (1, 2) for p in range(3) for q in range(3)]


def ets_damped(ys: Sequence[float], h: int) -> list[float]:
    """Exponential smoothing with additive error and additive damped trend, ETS(A,Ad,N), fitted by maximum likelihood
    (statsmodels). Falls back to the grid-searched Holt with too little history or a failed or non-finite fit."""
    return list(_ets_damped(tuple(float(y) for y in ys), h))


def arima(ys: Sequence[float], h: int) -> list[float]:
    """ARIMA(p,d,q) with p,q in 0..2 and d in 1..2 (drift term when d=1), the order chosen by AICc (statsmodels).
    An order is tried only when its AICc is finite; with no such order (very short history) a random walk with drift:
    the last value plus h times the mean quarterly change."""
    return list(_arima(tuple(float(y) for y in ys), h))


def _aicc(llf: float, k: int, n: int) -> float:
    return -2 * llf + 2 * k + 2 * k * (k + 1) / (n - k - 1)


@lru_cache(maxsize=4096)
def _ets_damped(ys: tuple[float, ...], h: int) -> tuple[float, ...]:
    if len(ys) >= MIN_DAMPED:
        from statsmodels.tsa.exponential_smoothing.ets import ETSModel
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                fit = ETSModel(np.asarray(ys), error="add", trend="add", damped_trend=True).fit(disp=False)
                out = tuple(float(x) for x in fit.forecast(h))
            if all(math.isfinite(x) for x in out):
                return out
        except (ValueError, np.linalg.LinAlgError):
            pass
    return tuple(ets(ys, h))


@lru_cache(maxsize=4096)
def _arima(ys: tuple[float, ...], h: int) -> tuple[float, ...]:
    if len(ys) == 0:
        return (0.0,) * h
    from statsmodels.tsa.arima.model import ARIMA
    y = np.asarray(ys)
    best: tuple[float, tuple[float, ...]] | None = None
    for p, d, q in ARIMA_ORDERS:
        k = p + q + (1 if d == 1 else 0) + 1  # AR and MA terms, drift, noise variance
        n = len(y) - d
        if n - k - 1 <= 0:
            continue
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                fit = ARIMA(y, order=(p, d, q), trend="t" if d == 1 else "n").fit()
                out = tuple(float(x) for x in fit.forecast(h))
        except (ValueError, np.linalg.LinAlgError):
            continue
        score = _aicc(fit.llf, k, n)
        if math.isfinite(score) and all(math.isfinite(x) for x in out) and (best is None or score < best[0]):
            best = (score, out)
    if best is not None:
        return best[1]
    step = (ys[-1] - ys[0]) / (len(ys) - 1) if len(ys) > 1 else 0.0
    return tuple(ys[-1] + (k + 1) * step for k in range(h))

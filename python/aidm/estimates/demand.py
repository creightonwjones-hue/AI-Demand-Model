"""Demand volatility and drift per hyperscaler (restraint design 2026-12-19 §5.2): the σ and drift behind the
real-options waiting premium. The firm's series is its cloud segment revenue (AWS, Google Cloud, Microsoft Intelligent
Cloud / Agents and Infra) or, for Meta, total revenue; growth is measured only between consecutive quarters of the same
series definition (tag). The firm's few quarters are pooled with the lab revenue the model loads (aiSpend history):
σ² = (n·s²_firm + N0·s²_lab) / (n + N0), N0 pseudo-quarters. Annualised log units."""
from __future__ import annotations

import math

LOOKBACK = 12  # quarters of history used
N0 = 8  # pseudo-quarters given to the lab series in the pooled variance


def _steps(points: list, last_q: int, lookback: int) -> list[float]:
    pts = sorted((p for p in points if last_q - lookback <= p[0] <= last_q), key=lambda p: p[0])
    out = []
    for a, b in zip(pts, pts[1:]):
        if b[0] - a[0] == 1 and a[2] == b[2] and a[1] > 0 and b[1] > 0:
            out.append(math.log(b[1] / a[1]))
    return out


def _var(xs: list[float]) -> float:
    m = sum(xs) / len(xs)
    return sum((x - m) ** 2 for x in xs) / (len(xs) - 1)


def estimate(firm: list, lab: list, last_q: int, lookback: int = LOOKBACK) -> dict:
    """firm, lab: [quarter number, value, series tag]; last_q: the last quarter known at the as-of date."""
    fs, ls = _steps(firm, last_q, lookback), _steps(lab, last_q, lookback)
    n = len(fs)
    v_f = _var(fs) if n >= 2 else None
    v_l = _var(ls) if len(ls) >= 2 else None
    if v_f is None and v_l is None:
        drift = 4 * sum(fs) / n if n else None
        return {"sigma": None, "drift": drift, "sigmaSe": None, "driftSe": None, "n": n,
                "source": f"no history to measure volatility ({n} firm step(s), {len(ls)} lab step(s))"}
    if v_f is None:
        var, src = v_l, f"lab revenue only ({len(ls)} steps; {n} firm step(s))"
    elif v_l is None:
        var, src = v_f, f"firm series only ({n} steps)"
    else:
        var, src = (n * v_f + N0 * v_l) / (n + N0), f"firm series ({n} steps) pooled with lab revenue ({len(ls)} steps, weight {N0})"
    q_sd = math.sqrt(var)
    drift_steps = fs if n else ls
    drift = 4 * sum(drift_steps) / len(drift_steps)
    m = max(n, 2)
    return {"sigma": 2 * q_sd, "drift": drift, "sigmaSe": 2 * q_sd / math.sqrt(2 * (m - 1)),
            "driftSe": 4 * q_sd / math.sqrt(len(drift_steps)), "n": n, "source": src}

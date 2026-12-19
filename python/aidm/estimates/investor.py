"""Investor reaction to capex news per hyperscaler (restraint design 2026-12-19 §5.4): an event study. Each event is an
earnings release (8-K item 2.02); the capex surprise is that quarter's log capex growth minus the mean of the previous
four; the abnormal return is the firm's log return minus the S&P 500's from the close before the release to the close
the trading day after. beta = least-squares slope of abnormal return on surprise over the last 8 events known at the
as-of date (negative: investors punish capex increases)."""
from __future__ import annotations

import math

LAST_EVENTS = 8
MIN_EVENTS = 4


def estimate(events: list[dict], as_of: str) -> dict:
    """events: {date, surprise, ar}, any order; only those dated on or before as_of count."""
    known = sorted((e for e in events if e["date"] <= as_of), key=lambda e: e["date"])[-LAST_EVENTS:]
    if len(known) < MIN_EVENTS:
        return {"beta": 0.0, "se": None, "events": len(known),
                "method": f"not measured (fewer than {MIN_EVENTS} earnings events with prices)"}
    xs, ys = [e["surprise"] for e in known], [e["ar"] for e in known]
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 0:
        return {"beta": 0.0, "se": None, "events": n, "method": "not measured (no variation in capex surprises)"}
    beta = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    resid = [y - my - beta * (x - mx) for x, y in zip(xs, ys)]
    se = math.sqrt(sum(r * r for r in resid) / (n - 2) / sxx) if n > 2 else None
    return {"beta": beta, "se": se, "events": n, "method": "event study"}


def events_for(prices: dict[str, float], index: dict[str, float], releases: list[str], capex: list[tuple[str, str, float]]) -> list[dict]:
    """prices/index: date → adjusted close; releases: earnings 8-K dates; capex: (quarter, first known date, value) per
    quarter in order. Each quarter is matched to the last release on or before its first known date (within 40 days)."""
    days = sorted(d for d in prices if d in index)
    out = []
    for i in range(5, len(capex)):
        q, known, v = capex[i]
        growth = [math.log(capex[j][2] / capex[j - 1][2]) for j in range(i - 4, i + 1) if capex[j - 1][2] > 0 and capex[j][2] > 0]
        if len(growth) < 5:
            continue
        rel = [r for r in releases if r <= known and _days(r, known) <= 40]
        if not rel:
            continue
        d = rel[-1]
        before = [x for x in days if x < d]
        after = [x for x in days if x > d]
        if not before or not after:
            continue
        a, b = before[-1], after[0]
        ar = math.log(prices[b] / prices[a]) - math.log(index[b] / index[a])
        out.append({"date": d, "quarter": q, "surprise": growth[-1] - sum(growth[:-1]) / 4, "ar": ar})
    return out


def _days(a: str, b: str) -> int:
    import datetime as dt
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days

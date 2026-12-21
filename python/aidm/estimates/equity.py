"""Share-price drop when a borrowing-funded cloud raises equity (cloud equity-raise design 2026-12-20): an event study
over the raises in data/manual/equity-raises.csv. The abnormal return is the firm's log return minus the S&P 500's from
the close before the announcement to the close of the first trading day after it (as investor.py); relative size is the
amount raised over market value (shares outstanding × the close before). drop = a + b × size, least squares over every
raise known at the as-of date, pooled across firms."""
from __future__ import annotations

import math

MIN_EVENTS = 4
ASSUMED = {"a": -0.03, "b": 0.0, "aSe": None, "bSe": None, "events": 0,
           "method": "assumption: −3% (Asquith & Mullins 1986)"}


def events_for(raises: list[dict], closes: dict[str, dict[str, float]], index: dict[str, float]) -> list[dict]:
    """raises: CSV rows; closes: firm → date → adjusted close; index: date → S&P 500 close."""
    out = []
    for r in raises:
        prices = closes.get(r["entity_id"], {})
        days = sorted(d for d in prices if d in index)
        before = [x for x in days if x < r["date"]]
        after = [x for x in days if x > r["date"]]
        if not before or not after:
            continue
        a, b = before[-1], after[0]
        out.append({"date": r["date"], "firm": r["entity_id"],
                    "size": float(r["usd"]) / (float(r["shares_outstanding"]) * prices[a]),
                    "ar": math.log(prices[b] / prices[a]) - math.log(index[b] / index[a])})
    return out


def estimate(events: list[dict], as_of: str) -> dict:
    known = [e for e in events if e["date"] <= as_of]
    n = len(known)
    if n < MIN_EVENTS:
        return {**ASSUMED, "method": f"{ASSUMED['method']}; {n} raise(s) known, fewer than {MIN_EVENTS}"}
    xs, ys = [e["size"] for e in known], [e["ar"] for e in known]
    mx, my = sum(xs) / n, sum(ys) / n
    flat_se = math.sqrt(sum((y - my) ** 2 for y in ys) / (n - 1) / n)
    flat = {"a": my, "b": 0.0, "aSe": flat_se, "bSe": None, "events": n}
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 0:
        return {**flat, "method": "flat: slope not measured (no variation in raise size)"}
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    a = my - b * mx
    s2 = sum((y - a - b * x) ** 2 for x, y in zip(xs, ys)) / (n - 2)
    b_se = math.sqrt(s2 / sxx)
    if abs(b) < b_se:
        return {**flat, "method": f"flat: slope not measured (b {b:.3f} below its standard error {b_se:.3f})"}
    a_se = math.sqrt(s2 * (1 / n + mx * mx / sxx))
    return {"a": a, "b": b, "aSe": a_se, "bSe": b_se, "events": n, "method": "event study, scaled by raise size"}

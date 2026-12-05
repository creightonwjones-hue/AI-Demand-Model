"""The rolling backtest report (rows, summary, turning points, flagged origins) from the engine's paths."""
from __future__ import annotations

from .benchmarks import arima, drift_step, ets, ets_damped
from .scoring import mape

TARGETS = ["nvidiaRevenue", "nvidiaDataCenter", "hyperscalerCapex", "anthropicRevenue"]
HORIZONS = 8
BENCHMARKS = ["naive", "drift", "ets", "etsDamped", "arima"]  # the model must beat every one (the gate)
STANDARD = "point-only (ranges scored in phase 6)"


def _sign(x: float) -> int:
    return (x > 0) - (x < 0)


def rolling_report(paths: list[dict]) -> dict:
    """Port of rollingBacktest's scoring: each step with a non-zero reported actual becomes a row with the model value
    and the naive, drift, Holt (`ets`), damped ETS and ARIMA benchmarks; a row is a turning point when the actual moved against the origin trend."""
    rows: list[dict] = []
    turning: list[dict] = []
    flagged: list[dict] = []
    for o in paths:
        if o["flagged"]:
            flagged.append({"origin": o["origin"], "conditions": o["flagged"]})
        for target in TARGETS:
            t = o["targets"].get(target)
            if not t:
                continue
            hist = t["hist"]
            last = hist[-1]
            step = drift_step(hist)
            path = ets(hist, HORIZONS)
            damped = ets_damped(hist, HORIZONS)
            ar = arima(hist, HORIZONS)
            trend = _sign(step)
            prev = last
            for st in t["steps"]:
                a = st["actual"]
                if a is None or a == 0:
                    prev = prev if a is None else a
                    continue
                h = st["horizon"]
                row = {"origin": o["origin"], "horizon": h, "target": target, "quarter": st["quarter"], "actual": a,
                       "model": st["model"], "naive": last, "drift": last + h * step, "ets": path[h - 1],
                       "etsDamped": damped[h - 1], "arima": ar[h - 1]}
                rows.append(row)
                if trend != 0 and _sign(a - prev) == -trend:
                    turning.append(row)
                prev = a
    summary = {}
    for target in TARGETS:
        rs = [r for r in rows if r["target"] == target]
        m = {k + "Mape": mape(rs, k) for k in ["model", *BENCHMARKS]}
        bench = min(m[k + "Mape"] for k in BENCHMARKS)
        beats = bool(rs) and m["modelMape"] < bench  # NaN compares false, as in JavaScript
        summary[target] = {**m, "beatsAllBenchmarks": beats, "n": len(rs)}
    return {"rows": rows, "summary": summary, "turningPoints": turning, "flaggedOrigins": flagged, "standard": STANDARD}

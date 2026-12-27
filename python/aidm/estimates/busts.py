"""Shapes of past investment busts (restraint design 2026-12-19 §6): peak-to-trough decline of the level, and quarters
from the peak of year-on-year growth (the first slowdown) to the level peak. Telecom: information processing equipment
other than computers, 1995-2005 (communication equipment is its largest part; the annual communication-equipment series
is reported as a check). Shale: mining exploration, shafts and wells, 2010-2018."""
from __future__ import annotations

WINDOWS = {"telecom": ("A937RC1Q027SBEA", "1995-01-01", "2005-12-31"),
           "shale": ("E318RC1Q027SBEA", "2010-01-01", "2018-12-31")}
CHECK = {"telecom": ("C275RC1A027NBEA", "1995-01-01", "2005-12-31")}


def shape(points: list[tuple[str, float]], quarterly: bool = True) -> dict:
    """The deepest fall from any peak to a later low. Not the fall from the highest point of the whole window: a crash
    followed by a new record would then count as no fall at all (fixed 2026-12-27)."""
    pts = sorted(points)
    vals = [v for _, v in pts]
    falls = [1 - min(vals[i:]) / v for i, v in enumerate(vals)]
    k = max(range(len(vals)), key=lambda i: falls[i]) if max(falls) > 0 else len(vals) - 1  # never falls: its last point
    trough = min(vals[k:])
    out = {"peak": pts[k][0], "peakToTrough": 1 - trough / vals[k]}
    if quarterly:
        lag = 4
        yoy = [(i, vals[i] / vals[i - lag]) for i in range(lag, k + 1) if vals[i - lag] > 0]
        g = max(yoy, key=lambda t: t[1])[0] if yoy else k
        out["slowdownToPeak"] = k - g
    return out


def bust_shapes(series: dict[str, dict]) -> dict:
    out = {}
    for name, (sid, a, b) in WINDOWS.items():
        pts = [(p["date"], p["value"]) for p in series[sid]["points"] if a <= p["date"] <= b]
        out[name] = {**shape(pts), "series": sid}
    for name, (sid, a, b) in CHECK.items():
        pts = [(p["date"], p["value"]) for p in series[sid]["points"] if a <= p["date"] <= b]
        out[name]["annualCheck"] = {**shape(pts, quarterly=False), "series": sid}
    keys = list(WINDOWS)
    out["range"] = {m: [min(out[k][m] for k in keys), max(out[k][m] for k in keys)] for m in ["peakToTrough", "slowdownToPeak"]}
    return out

"""Bust constraint (restraint design 2026-12-19 §6): a simulated capex path with every warning sign at bust level must
fall like past investment busts did. Its peak-to-trough decline and its quarters from the growth peak to the level peak
must lie within the telecom/shale range (estimates.json `busts.range`), widened by 0.1 and by 2 quarters."""
from __future__ import annotations

from aidm.estimates.busts import shape

# Restraint Task 10 ruling: the warning signs sit at bust level for one bust episode of 4 quarters (the re-acceleration
# scenario's episode), then follow the model; held for all 16 quarters nothing could let a bust bottom out.
BUST_EPISODE_QUARTERS = 4
PTT_SLACK = 0.1
SLOWDOWN_SLACK = 2


def bust_check(path: list[float], ranges: dict) -> dict:
    pts = [(f"{i:04d}", float(v)) for i, v in enumerate(path)]
    s = shape(pts, quarterly=True)
    lo, hi = ranges["peakToTrough"]
    slo, shi = ranges["slowdownToPeak"]
    ok = lo - PTT_SLACK <= s["peakToTrough"] <= hi + PTT_SLACK and slo - SLOWDOWN_SLACK <= s["slowdownToPeak"] <= shi + SLOWDOWN_SLACK
    return {"ok": bool(ok), "peakToTrough": s["peakToTrough"], "slowdownToPeak": s["slowdownToPeak"]}

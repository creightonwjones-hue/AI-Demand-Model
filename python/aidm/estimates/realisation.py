"""Announced-deal realisation rates by deal type (port of realisationFactors' rates in src/engine/players/deals.ts):
the median realised ÷ announced share of the public cases of each type, or of all cases pooled when a type has fewer
than MIN_CASES."""
from __future__ import annotations

BASE_TYPES = ["equity", "capacity-guarantee", "compute-lease", "chip-purchase", "loan"]
MIN_CASES = 3


def median(xs: list[float]) -> float:
    s = sorted(xs)
    if not s:
        return float("nan")
    m = len(s) // 2
    return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2


def rates_and_pooled(deal_types: list[str], points: dict[str, list[float]], min_cases: int = MIN_CASES) -> tuple[dict[str, float], float]:
    """`deal_types`: types of the deals known (in first-seen order); `points`: realisation points known per type."""
    keys = list(dict.fromkeys([*deal_types, *BASE_TYPES]))
    by_type = {t: list(points.get(t, [])) for t in keys}
    pooled = [x for t in keys for x in by_type[t]]
    pooled_rate = median(pooled) if pooled else 1.0
    return {t: median(xs) if len(xs) >= min_cases else pooled_rate for t, xs in by_type.items()}, pooled_rate


def rates_at(deal_types: list[str], points: dict[str, list[float]], min_cases: int = MIN_CASES) -> dict[str, float]:
    return rates_and_pooled(deal_types, points, min_cases)[0]


def realisation_steps(deals: list[dict], series: list[dict]) -> list[dict]:
    """Rates as a step function over as-of dates: a new entry at each date the known deals or realisation points
    change (exact for any as-of date). The first entry, from 0000-00-00, covers dates before any data."""
    real = {s["id"][len("realisation-"):]: s["points"] for s in series if s["id"].startswith("realisation-")}
    dates = sorted({"0000-00-00", *(d["announced"] for d in deals), *(p["asKnownAt"] for pts in real.values() for p in pts)})
    out: list[dict] = []
    for date in dates:
        types = list(dict.fromkeys(t for d in deals if d["announced"] <= date for t in d["types"]))
        known = {t: [p["value"] for p in pts if p["asKnownAt"] <= date] for t, pts in real.items()}
        rates, pooled = rates_and_pooled(types, known)
        if out and out[-1]["rates"] == rates and out[-1]["pooled"] == pooled:
            continue
        out.append({"from": date, "rates": rates, "pooled": pooled})
    return out

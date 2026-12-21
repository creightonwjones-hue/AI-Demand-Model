# Restraint Task 3: demand volatility and drift, investor reaction, bust shapes (design 2026-12-19 §5.2, §5.4, §6).
import json
import math

import numpy as np

from conftest import ROOT

EST = json.loads((ROOT / "data" / "build" / "estimates.json").read_text())
FIRMS = ["microsoft", "alphabet", "amazon", "meta"]


def _walk(n: int, step_sd: float, drift: float, seed: int, tag: str = "t") -> list[tuple[int, float, str]]:
    rng = np.random.default_rng(seed)
    v, out = 100.0, []
    for q in range(n + 1):
        out.append((8000 + q, v, tag))
        v *= math.exp(drift + step_sd * rng.standard_normal())
    return out


def test_demand_sigma_shrinks_toward_lab_series():
    from aidm.estimates.demand import estimate
    lab = _walk(60, 0.30, 0.2, 1, "labs")  # volatile lab revenue covering every window
    lab_only = estimate([], lab, 8040, lookback=40)["sigma"]
    short = [(q + 36, v, t) for q, v, t in _walk(4, 0.05, 0.05, 2)]  # 4 calm firm steps ending 8040
    long = _walk(40, 0.05, 0.05, 2)  # 40 calm firm steps ending 8040
    s_short = estimate(short, lab, 8040, lookback=40)["sigma"]
    s_long = estimate(long, lab, 8040, lookback=40)["sigma"]
    assert s_long < s_short < lab_only


def test_demand_growth_is_never_measured_across_a_segment_redefinition():
    from aidm.estimates.demand import estimate
    pts = [(8000, 10.0, "a"), (8001, 11.0, "a"), (8002, 30.0, "b"), (8003, 33.0, "b")]
    out = estimate(pts, [], 8003)
    assert out["n"] == 2
    assert math.isclose(out["drift"], 4 * math.log(1.1), rel_tol=1e-9)


def test_demand_without_any_history_says_so():
    from aidm.estimates.demand import estimate
    out = estimate([], [], 8010)
    assert out["sigma"] is None and out["drift"] is None and "no history" in out["source"]


def test_demand_has_every_pipeline_date():
    demand = EST["demand"]
    assert set(EST["conditions"]) <= set(demand)  # every condition date plus every backtest origin's as-of date
    assert {k.split("|")[0] for k in EST["government"]} <= set(demand)
    for d in demand:
        assert set(demand[d]) == set(FIRMS), d
    assert set(EST["investor"]) == set(demand)


def test_investor_falls_back_with_reason():
    from aidm.estimates.investor import estimate
    out = estimate([], "2026-11-30")
    assert out == {"beta": 0.0, "se": None, "events": 0, "method": "not measured (fewer than 4 earnings events with prices)"}


def test_investor_slope_on_capex_surprise():
    from aidm.estimates.investor import estimate
    events = [{"date": f"2025-0{m}-01", "surprise": s, "ar": -0.5 * s + e}
              for m, s, e in [(1, 0.1, 0.0), (2, -0.1, 0.001), (3, 0.2, -0.001), (4, 0.0, 0.0), (5, 0.3, 0.0)]]
    out = estimate(events, "2025-12-31")
    assert math.isclose(out["beta"], -0.5, abs_tol=0.02) and out["events"] == 5 and out["method"] == "event study"
    assert estimate(events, "2025-03-15")["events"] == 3  # only events known by the as-of date


def test_bust_shapes_known_case():
    from aidm.estimates.busts import shape
    vals = [10, 11, 13, 16, 18, 19, 20, 18, 14, 10, 11]
    pts = [(f"{2000 + (i + 4) // 4}-{((i + 4) % 4) * 3 + 1:02d}-01", v) for i, v in enumerate(vals)]
    out = shape(pts)
    assert math.isclose(out["peakToTrough"], 0.5)
    # year-on-year growth peaks at index 4 (18/10), the level at index 6: two quarters apart
    assert out["slowdownToPeak"] == 2


def test_real_busts_in_plausible_range():
    b = EST["busts"]
    assert 0.2 < b["telecom"]["peakToTrough"] < 0.8
    assert 0.3 < b["shale"]["peakToTrough"] < 0.9
    lo, hi = b["range"]["peakToTrough"]
    assert lo <= min(b["telecom"]["peakToTrough"], b["shale"]["peakToTrough"]) and hi >= max(b["telecom"]["peakToTrough"], b["shale"]["peakToTrough"])


# ---- Cloud equity-raise design 2026-12-20: drop = a + b × relative size, pooled over raises known at the as-of date.
from aidm.estimates import equity  # noqa: E402


def _ev(date, size, ar):
    return {"date": date, "firm": "x", "size": size, "ar": ar}


def test_estimate_before_any_raise_is_assumed():
    e = equity.estimate([_ev("2025-09-10", 0.05, -0.03)] * 5, "2024-12-31")
    assert e["a"] == -0.03 and e["b"] == 0 and e["events"] == 0 and "assumption" in e["method"]
    assert e["aSe"] is None and e["bSe"] is None


def test_estimate_flat_when_slope_unmeasured():
    evs = [_ev(f"2026-0{i}-01", 0.05, ar) for i, ar in enumerate([-0.02, -0.04, -0.06, -0.08], start=1)]
    e = equity.estimate(evs, "2026-12-31")
    assert math.isclose(e["a"], -0.05) and e["b"] == 0 and e["method"].startswith("flat") and e["events"] == 4


def test_estimate_scaled():
    evs = [_ev(f"2026-0{i}-01", s, -0.02 - 0.5 * s) for i, s in enumerate([0.01, 0.03, 0.05, 0.08, 0.12], start=1)]
    e = equity.estimate(evs, "2026-12-31")
    assert math.isclose(e["a"], -0.02, abs_tol=1e-9) and math.isclose(e["b"], -0.5, abs_tol=1e-9)
    assert e["bSe"] is not None and e["events"] == 5


def test_events_for_window():
    raises = [{"entity_id": "x", "date": "2026-01-07", "usd": "1e9", "shares_outstanding": "1e8"}]
    closes = {"x": {"2026-01-05": 100.0, "2026-01-06": 100.0, "2026-01-07": 50.0, "2026-01-08": 101.0}}
    index = {"2026-01-05": 10.0, "2026-01-06": 10.0, "2026-01-07": 99.0, "2026-01-08": 10.3}
    [e] = equity.events_for(raises, closes, index)
    assert e["date"] == "2026-01-07" and e["firm"] == "x"
    assert math.isclose(e["ar"], math.log(1.01) - math.log(1.03))
    assert math.isclose(e["size"], 1e9 / (1e8 * 100.0))


def test_committed_equity_estimate():
    latest = max(EST["equity"])
    e = EST["equity"][latest]
    assert e["events"] >= 6 and e["a"] <= 0

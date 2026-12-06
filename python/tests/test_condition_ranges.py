# Step P upgrade 4: condition ranges from past forecast errors, chosen per condition by a real-time replay.
import math

import numpy as np
from statistics import NormalDist

from aidm.estimates.conditions import error_band, estimate, range_check

K = 1.645
LOOK = 20


def _pts(xs, mode="level", start=1000):
    return [[start + i, (math.exp(x) if mode == "log" else x), "s"] for i, x in enumerate(xs)]


def _random_walk(n, seed=0):
    return list(np.cumsum(np.random.default_rng(seed).normal(0, 1, n)))


def _mean_reverting(n, seed=0, phi=0.7):
    rng, x, out = np.random.default_rng(seed), 0.0, []
    for _ in range(n):
        x = phi * x + rng.normal(0, 1)
        out.append(x)
    return out


def _inputs(xs, mode="level"):
    pts = _pts(xs, mode)
    return {"method": "hold-last", "volMode": mode, "lastQ": pts[-1][0], "lookback": LOOK, "points": pts}


def test_random_walk_history_keeps_the_random_walk_range():
    est = estimate(_inputs(_random_walk(240)), K)
    assert est["rangeCheck"]["randomWalk"] <= est["rangeCheck"]["errors"]
    assert "errorBand" not in est


def test_mean_reverting_history_gets_the_error_range_and_it_levels_off():
    xs = _mean_reverting(240)
    est = estimate(_inputs(xs), K)
    assert est["rangeCheck"]["errors"] < est["rangeCheck"]["randomWalk"]
    band = est["errorBand"]
    width = lambda h: band["hi"][h - 1] - band["lo"][h - 1]
    rw = lambda h: 2 * K * est["sigma"] * math.sqrt(h)
    assert width(16) < rw(16)  # stops widening, unlike a random walk
    assert band["origins"] == 239  # every quarter before the last is an origin of some error


def test_band_contains_the_path_and_never_narrows():
    lo, hi = error_band(_pts([0.0] * 5 + list(np.linspace(0, 50, 100))), "level", 1104, K)  # always rising: errors > 0
    assert all(x <= 0 for x in lo) and all(x >= 0 for x in hi)
    assert all(b <= a for a, b in zip(lo, lo[1:])) and all(b >= a for a, b in zip(hi, hi[1:]))


def test_band_matches_quantiles_of_hold_last_errors():
    xs = _mean_reverting(200, seed=3)
    lo, hi = error_band(_pts(xs), "level", 1199, K)
    e1 = np.diff(xs)
    assert math.isclose(hi[0], max(0, np.quantile(e1, NormalDist().cdf(K))), rel_tol=1e-12)
    assert math.isclose(lo[0], min(0, np.quantile(e1, 1 - NormalDist().cdf(K))), rel_tol=1e-12)


def test_log_conditions_measure_errors_in_logs():
    xs = _mean_reverting(200, seed=4)
    lo_l, hi_l = error_band(_pts(xs, "log"), "log", 1199, K)
    lo, hi = error_band(_pts(xs), "level", 1199, K)
    assert np.allclose(lo_l, lo) and np.allclose(hi_l, hi)


def test_only_known_history_is_used():
    xs = _mean_reverting(240, seed=5)
    a = estimate({**_inputs(xs), "lastQ": 1150}, K)
    b = estimate({**_inputs(xs[:151]), "lastQ": 1150}, K)
    assert a == b


def test_short_history_has_no_check_and_no_error_range():
    est = estimate(_inputs(_mean_reverting(30)), K)
    assert "errorBand" not in est and "rangeCheck" not in est
    assert range_check(_pts(_mean_reverting(30)), "level", 1029, LOOK, K) is None


def test_a_change_of_source_is_never_an_error():
    pts = _pts(_mean_reverting(200, seed=6))
    pts = [[q, v + (100 if q >= 1100 else 0), "a" if q < 1100 else "b"] for q, v, _ in pts]
    lo, hi = error_band(pts, "level", 1199, K)
    assert hi[0] < 10 and lo[0] > -10

# Step P upgrade 1: damped exponential smoothing and ARIMA benchmarks (statsmodels).
import math

from aidm.backtest.benchmarks import arima, ets, ets_damped

LINE = [100.0 + 10.0 * t for t in range(12)]
GROWTH = [8.3, 6.7, 5.9, 6.1, 7.2, 13.5, 18.1, 22.1, 26.0, 30.0, 35.1, 39.3, 44.1, 46.7, 57.0, 68.1, 81.6]


def test_arima_continues_a_straight_line():
    out = arima(LINE, 4)
    assert all(math.isclose(x, 220.0 + 10.0 * k, rel_tol=1e-3) for k, x in enumerate(out))


def test_arima_short_history_falls_back_to_drift():
    assert arima([10.0, 12.0, 15.0, 16.0], 3) == [18.0, 20.0, 22.0]
    assert arima([5.0], 2) == [5.0, 5.0]


def test_damped_ets_follows_a_line_but_flattens():
    out = ets_damped(LINE, 8)
    assert out[0] > LINE[-1]
    assert all(b >= a - 1e-9 for a, b in zip(out, out[1:]))  # still rising (or flat)
    assert out[-1] <= LINE[-1] + 8 * 10.0 + 1e-6  # never beyond the straight line


def test_benchmarks_are_finite_on_real_shaped_history():
    for f in (ets_damped, arima):
        for n in range(1, len(GROWTH) + 1):
            out = f(GROWTH[:n], 8)
            assert len(out) == 8 and all(math.isfinite(x) for x in out), (f.__name__, n)


def test_damped_ets_falls_back_to_holt_when_too_short():
    assert ets_damped([3.0], 2) == ets([3.0], 2)
    assert ets_damped([], 2) == [0.0, 0.0]


def test_benchmarks_are_deterministic():
    assert arima(GROWTH, 8) == arima(list(GROWTH), 8)
    assert ets_damped(GROWTH, 8) == ets_damped(list(GROWTH), 8)

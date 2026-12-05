# Step P Task 4: forecast benchmarks and backtest scoring, ported from src/engine/backtest.ts and calibrate.ts.
# Every test reads its inputs from the frozen fixtures, never a live engine run (Review Focus 5).
import json
import math
import pathlib

from aidm.backtest.benchmarks import ets
from aidm.backtest.report import rolling_report
from aidm.backtest.scoring import decision_fit_rows, fit_rows, holdout_rows, objective, validation_rows

FIX = pathlib.Path(__file__).parent / "fixtures"
load = lambda f: json.loads((FIX / f).read_text())


def close(a, b, rel=1e-9):
    if isinstance(a, float) and math.isnan(a):
        return b is None or (isinstance(b, float) and math.isnan(b))
    if a is None or b is None:
        return a is None and b is None
    return math.isclose(a, b, rel_tol=rel, abs_tol=1e-6 if b == 0 else 0)


def same(a, b):
    """Deep equality with numbers within 1e-9 relative; NaN (Python) matches null (JSON from JavaScript)."""
    if isinstance(b, dict):
        return isinstance(a, dict) and a.keys() == b.keys() and all(same(a[k], b[k]) for k in b)
    if isinstance(b, list):
        return isinstance(a, list) and len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(b, (int, float)) and not isinstance(b, bool) or (b is None and isinstance(a, float)):
        return close(float(a), None if b is None else float(b))
    return a == b


def test_ets_matches_typescript():
    f = load("ets.json")
    for c in f["cases"]:
        out = ets(c["hist"], f["h"])
        assert all(close(x, y) for x, y in zip(out, c["out"])), c["hist"][:3]


NEW_ROW_KEYS = {"etsDamped", "arima"}  # Step P upgrade 1: benchmarks the TypeScript never had
NEW_SUMMARY_KEYS = {"etsDampedMape", "arimaMape"}


def _old_shape(report: dict) -> dict:
    """The report without upgrade 1's benchmarks; beatsAllBenchmarks recomputed over the old three."""
    strip = lambda r: {k: v for k, v in r.items() if k not in NEW_ROW_KEYS}
    summary = {}
    for t, v in report["summary"].items():
        old = {k: x for k, x in v.items() if k not in NEW_SUMMARY_KEYS}
        old["beatsAllBenchmarks"] = bool(v["n"]) and v["modelMape"] < min(v["naiveMape"], v["driftMape"], v["etsMape"])
        summary[t] = old
    return {**report, "rows": [strip(r) for r in report["rows"]], "turningPoints": [strip(r) for r in report["turningPoints"]],
            "summary": summary}


def test_report_matches_typescript():
    """Every key the TypeScript report had is unchanged."""
    for name in ["rules", "games"]:
        f = load(f"backtest-{name}.json")
        out = _old_shape(rolling_report(f["paths"]))
        assert same(json.loads(json.dumps(out, allow_nan=True)), f["report"]), name


def test_report_scores_damped_ets_and_arima():
    f = load("backtest-games.json")
    rep = rolling_report(f["paths"])
    assert all(NEW_ROW_KEYS <= r.keys() and math.isfinite(r["etsDamped"]) and math.isfinite(r["arima"]) for r in rep["rows"])
    for t, v in rep["summary"].items():
        if v["n"]:
            bench = min(v["naiveMape"], v["driftMape"], v["etsMape"], v["etsDampedMape"], v["arimaMape"])
            assert v["beatsAllBenchmarks"] == (v["modelMape"] < bench), t


def test_objective_and_splits_match():
    f = load("objective.json")
    rows = f["rows"]
    assert close(objective(rows), f["all"])
    for fn, key in [(fit_rows, "fit"), (holdout_rows, "holdout"), (decision_fit_rows, "decisionFit"), (validation_rows, "validation")]:
        assert close(objective(fn(rows)), f[key]), key

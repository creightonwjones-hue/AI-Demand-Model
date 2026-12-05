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


def test_report_matches_typescript():
    for name in ["rules", "games"]:
        f = load(f"backtest-{name}.json")
        assert same(json.loads(json.dumps(rolling_report(f["paths"]), allow_nan=True)), f["report"]), name


def test_objective_and_splits_match():
    f = load("objective.json")
    rows = f["rows"]
    assert close(objective(rows), f["all"])
    for fn, key in [(fit_rows, "fit"), (holdout_rows, "holdout"), (decision_fit_rows, "decisionFit"), (validation_rows, "validation")]:
        assert close(objective(fn(rows)), f[key]), key

# Step P Task 6: the estimates the engine used to compute for itself, ported to Python (frozen fixtures only).
import json
import math
import pathlib

from aidm.estimates.conditions import sigma, start_growth
from aidm.estimates.government import fit
from aidm.estimates.realisation import rates_at

FIX = pathlib.Path(__file__).parent / "fixtures"
load = lambda f: json.loads((FIX / f).read_text())
close = lambda a, b: math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)


def test_realisation_rates_match_typescript():
    f = load("realisation.json")
    for d in f["dates"]:
        got = rates_at(d["dealTypes"], d["points"], f["minCases"])
        assert got.keys() == d["rates"].keys(), d["asOf"]
        assert all(close(got[k], d["rates"][k]) for k in got), d["asOf"]


def test_condition_estimates_match_typescript():
    for cid, c in load("conditions.json")["conditions"].items():
        if c["method"] == "hold-last":
            got = sigma(c["points"], c["volMode"], c["lastQ"], c["lookback"])
            assert (got is None and c["sigma"] is None) or close(got, c["sigma"]), cid
        else:
            assert close(start_growth(c["points"], c["lastQ"], c["lookback"], c["growthSeriesLast"], c["longRunLogGrowth"]), c["growth"]), cid


def test_government_fit_improves_on_the_typescript_fit():
    """Upgrade 3: the exact optimum sits within 1e-3 of the old 2,000-step fit and is never worse on the posterior;
    the move count is the same."""
    import numpy as np
    from aidm.estimates.government import DIRS, log_posterior
    f = load("government.json")
    for g in f["fits"]:
        got, want = fit(g["inputs"], f["priorSd"]), g["output"]
        key = (g["asOf"], g["start"], g["combo"])
        assert got["moves"] == want["moves"], key
        assert got["weights"].keys() == want["weights"].keys(), key
        assert all(abs(got["weights"][k] - want["weights"][k]) < 1e-3 for k in want["weights"]), key
        inp = g["inputs"]
        X = np.array(inp["X"], dtype=float).reshape(len(inp["X"]), len(DIRS), len(inp["keys"]))
        post = lambda w: log_posterior(np.array([w[k] for k in inp["keys"]]), X, np.array(inp["actual"], dtype=int),
                                       np.array(inp["active"], dtype=bool), f["priorSd"])
        assert post(got["weights"]) >= post(want["weights"]) - 1e-12, key


def test_growth_is_never_measured_across_a_change_of_source():
    # quarters 1–2 Anthropic only, quarter 3 Anthropic + OpenAI: the 2→3 step is a splice, not growth
    pts = [[1, 10.0, "A"], [2, 20.0, "A"], [3, 50.0, "A+O"]]
    from aidm.estimates.conditions import growth_estimate
    g = growth_estimate(pts, 3, 4, None, 0.01)
    assert g == {"growth": math.log(2.0), "basis": "history", "steps": 1}
    assert growth_estimate([[3, 50.0, "A+O"]], 3, 4, 12.0, 0.01) == {"growth": math.log(1.12) / 4, "basis": "series"}
    assert growth_estimate([[3, 50.0, "A+O"]], 3, 4, None, 0.01) == {"growth": 0.01, "basis": "long-run"}


def test_a_single_point_has_no_volatility():
    assert sigma([[5, 2.0, "s"]], "log", 5, 8) is None
    assert close(sigma([[4, 2.0, "s"], [5, 4.0, "s"]], "log", 5, 8), math.log(2.0))
    assert sigma([[4, 2.0, "s"], [5, 4.0, "t"]], "log", 5, 8) is None  # a splice is not a move

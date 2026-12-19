# Step P upgrade 5: ABC-SMC over the decision settings (toy problems with a known answer; no engine).
import math

import numpy as np

from aidm.calibrate.abc import abc_smc, make_prior, summarise

PARAMS = {"a": {"value": 2.0, "min": 0, "max": 100}, "b": {"value": 0.5, "min": 0, "max": 1},
          "c": {"value": 10.0, "min": 0, "max": 1000}}


def _dist(truth):
    """Distance on log scale to a known truth; 'c' has no effect (inert)."""
    return lambda batch: [abs(math.log(v["a"] / truth["a"])) + abs(math.log(v["b"] / truth["b"])) for v in batch]


def test_prior_is_quarter_to_four_times_inside_bounds():
    pr = make_prior(PARAMS, ["a", "b"])
    assert math.isclose(pr["a"]["lo"], 0.5) and math.isclose(pr["a"]["hi"], 8.0)
    assert math.isclose(pr["b"]["lo"], 0.125) and pr["b"]["hi"] == 1  # capped at max


def test_posterior_concentrates_on_the_truth_and_respects_bounds():
    truth = {"a": 3.0, "b": 0.4}
    pr = make_prior(PARAMS, ["a", "b"])
    out = abc_smc(_dist(truth), pr, n=200, generations=6, max_runs=20000, seed=1)
    s = summarise(out, pr)
    for k in ("a", "b"):
        assert s[k]["p05"] < truth[k] < s[k]["p95"], k
        assert s[k]["p95"] / s[k]["p05"] < (pr[k]["hi"] / pr[k]["lo"]) ** 0.3, k  # far narrower than the prior
    vals = np.array([[p["values"][k] for k in ("a", "b")] for p in out["particles"]])
    assert (vals[:, 0] >= 0.5).all() and (vals[:, 0] <= 8).all() and (vals[:, 1] <= 1).all()
    assert math.isclose(sum(p["weight"] for p in out["particles"]), 1.0)
    eps = [g["epsilon"] for g in out["generations"][1:]]  # generation 0 samples the prior (no tolerance)
    assert all(b <= a for a, b in zip(eps, eps[1:]))


def test_same_seed_same_answer_whatever_the_batch_size():
    pr = make_prior(PARAMS, ["a", "b"])
    d = _dist({"a": 3.0, "b": 0.4})
    x = abc_smc(d, pr, n=50, generations=3, max_runs=5000, seed=7, batch=8)
    y = abc_smc(d, pr, n=50, generations=3, max_runs=5000, seed=7, batch=16)
    assert x["particles"] == y["particles"] and x["generations"] == y["generations"]


def test_a_setting_the_data_ignores_stays_as_wide_as_its_prior():
    pr = make_prior(PARAMS, ["a", "b", "c"])
    out = abc_smc(_dist({"a": 3.0, "b": 0.4}), pr, n=200, generations=4, max_runs=20000, seed=2)
    s = summarise(out, pr)
    assert s["c"]["shrink"] > 0.6  # 90% posterior width over 90% prior width, log scale
    assert s["a"]["shrink"] < 0.4


def test_run_budget_stops_the_search():
    pr = make_prior(PARAMS, ["a", "b"])
    out = abc_smc(_dist({"a": 3.0, "b": 0.4}), pr, n=50, generations=10, max_runs=300, seed=3)
    assert out["runs"] <= 300 + 50 and out["stopped"] == "run budget"


def test_abc_on_the_engine_small(engine, tmp_path):
    """A tiny live run: inert settings are found, every particle carries its fit, validation and held-out errors, and
    the posterior file is written; One path settings are untouched."""
    import json
    from aidm.calibrate.abc_run import run_abc
    before = (ROOT / "config" / "engine-params.json").read_text()
    out = run_abc([engine], n=4, generations=2, max_runs=40, origins=["2024Q4", "2025Q1"],
                  keys=["lambdaHyperscaler", "qWeight", "entryCost"], path=tmp_path / "post.json")
    saved = json.loads((tmp_path / "post.json").read_text())
    assert saved["particles"] and saved["summary"].keys() == set(saved["sampled"]) | set(saved["inert"])
    assert set(saved["sampled"]) | set(saved["inert"]) == {"lambdaHyperscaler", "qWeight", "entryCost"}
    p = saved["particles"][0]
    # restraint design §6: the distance is the recency-weighted fit plus per-firm shrinkage, recorded beside the plain fit
    assert {"fit", "validation", "holdout", "distance"} <= p["info"].keys() and math.isclose(p["distance"], p["info"]["distance"])
    assert out["point"]["fit"] > 0
    assert (ROOT / "config" / "engine-params.json").read_text() == before


ROOT = __import__("pathlib").Path(__file__).resolve().parents[2]

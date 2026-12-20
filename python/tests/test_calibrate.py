# Step P Task 5: calibration search, ablation and gate, ported from src/engine/calibrate.ts and ablation.ts
# (with the behaviours the deleted Vitest tests checked).
import hashlib
import json
import math
import pathlib

import pytest

from aidm.backtest.report import rolling_report
from aidm.backtest.scoring import ALL_ORIGINS, objective, validation_rows
from aidm.calibrate.ablation import ablate, backtest_gate, keep_theory
from aidm.calibrate.search import calibrate_decisions, calibrate_grid, load_params
from conftest import ROOT, load_theories

FIX = pathlib.Path(__file__).parent / "fixtures"
load = lambda f: json.loads((FIX / f).read_text())
FINGERPRINT = hashlib.sha256("\n".join((ROOT / "data" / "build" / f"{f}.json").read_text()
                                       for f in ["entities", "financials", "series", "deals", "sites"]).encode()).hexdigest()


def all_on(th: dict) -> dict:
    return {"decisionsMode": "games", "theories": {k: {**v, "enabled": True} for k, v in th["theories"].items()}}


def live(fixture: dict):
    if fixture["fingerprint"] != FINGERPRINT:
        pytest.skip("the build changed since the parity fixture was exported (Review Focus 5)")


def test_small_calibration_matches_typescript(engine):
    f = load("calibrate-small.json"); live(f)
    res = calibrate_decisions(engine, f["params"], f["keys"], f["theories"], f["points"], f["sweeps"], f["origins"])
    assert {k: res["best"][k]["value"] for k in f["keys"]} == f["result"]["values"]
    assert math.isclose(res["fitMape"], f["result"]["fitMape"], rel_tol=1e-9)
    assert math.isclose(res["holdoutMape"], f["result"]["holdoutMape"], rel_tol=1e-9)
    assert res["tried"] == f["result"]["tried"]


def test_small_ablation_matches_typescript(engine):
    f = load("ablate-small.json"); live(f)
    rows = ablate(engine, f["params"], f["theories"], f["origins"])
    assert [r["theory"] for r in rows] == [r["theory"] for r in f["rows"]]
    for a, b in zip(rows, f["rows"]):
        assert a["kept"] == b["kept"]
        assert math.isclose(a["validationWith"], b["validationWith"], rel_tol=1e-9)
        assert math.isclose(a["validationWithout"], b["validationWithout"], rel_tol=1e-9)


def test_ablation_rules(engine):
    rows = ablate(engine, load_params(), all_on(load_theories()), ["2025Q2", "2025Q4"])
    assert sorted(r["theory"] for r in rows) == sorted(load_theories()["theories"])
    capture = next(r for r in rows if r["theory"] == "regulatoryCapture")  # no lobbying data: the term is always zero
    assert math.isclose(capture["validationWithout"], capture["validationWith"], rel_tol=1e-10) and not capture["kept"]
    assert all(r["kept"] == keep_theory(r["theory"], r["validationWith"], r["validationWithout"]) for r in rows)
    # theories are chosen on the 2025Q3–Q4 validation slice (final review #3)
    v = objective(validation_rows(rolling_report(engine.backtest_paths(["2025Q2", "2025Q4"], all_on(load_theories())))["rows"]))
    assert math.isclose(rows[0]["validationWith"], v, rel_tol=1e-10)


def test_gate():
    ok = {"modelMape": 10, "naiveMape": 20, "driftMape": 15, "etsMape": 12, "beatsAllBenchmarks": True, "n": 5}
    bad = {**ok, "modelMape": 13, "beatsAllBenchmarks": False}
    assert backtest_gate({"nvidiaRevenue": ok, "nvidiaDataCenter": ok, "hyperscalerCapex": ok})["pass"]
    g = backtest_gate({"nvidiaRevenue": ok, "nvidiaDataCenter": bad, "hyperscalerCapex": ok})
    assert not g["pass"] and g["failing"] == ["nvidiaDataCenter"]


def test_rules_mode_reproduces_committed_backtest(engine):
    committed = json.loads((ROOT / "data" / "build" / "backtest-rules.json").read_text())
    r = rolling_report(engine.backtest_paths(ALL_ORIGINS, {**load_theories(), "decisionsMode": "rules"}))
    assert [x["model"] for x in r["rows"]] == [x["model"] for x in committed["rows"]]


def test_decision_calibration_stays_in_bounds(engine):
    p = load_params()
    res = calibrate_decisions(engine, p, ["behindPenalty"], all_on(load_theories()), 3, 1, ["2024Q4", "2025Q2", "2025Q4"])
    v = res["best"]["behindPenalty"]["value"]
    assert p["behindPenalty"]["min"] <= v <= p["behindPenalty"]["max"]
    assert math.isfinite(res["fitMape"]) and res["tried"] == 3


def test_grid_calibration_bounds_and_unknown_keys(engine):
    p = load_params()
    res = calibrate_grid(engine, p, {"overExtrapolation": [0.8, 1.0, 1.2]})
    assert res["best"]["overExtrapolation"]["value"] in [0.8, 1.0, 1.2]
    assert math.isfinite(res["fitMape"]) and math.isfinite(res["holdoutMape"])
    hi = p["overExtrapolation"]["max"]
    assert calibrate_grid(engine, p, {"overExtrapolation": [hi + 10]})["best"]["overExtrapolation"]["value"] == p["overExtrapolation"]["value"]
    with pytest.raises(KeyError, match="unknown param: notAParam"):
        calibrate_grid(engine, p, {"notAParam": [1]})


def test_refit_on_kept_theories_starts_from_the_better_start(engine):
    """Refit after ablation: the coordinate search starts from whichever fits better on the fit quarters — the current
    values or the best particle of a posterior calibrated on the same theories — and never ends worse than that start."""
    from aidm.calibrate.search import refit_on_kept
    params, th, origins, keys = load_params(), load_theories(), ["2024Q4", "2025Q1"], ["lambdaHyperscaler", "qWeight"]
    good = {"configuration": "shipped theories (config/theories.json)", "theoriesOn": sorted(k for k, v in th["theories"].items() if v["enabled"]),
            "particles": [{"values": {"lambdaHyperscaler": 7.5, "qWeight": 0.02}, "distance": 1.0},
                          {"values": {"lambdaHyperscaler": 80.0, "qWeight": 0.5}, "distance": 9.0}]}
    res = refit_on_kept(engine, params, th, keys, points=3, sweeps=1, origins=origins, posterior=good)
    assert res["start"] in ("current", "posterior")
    assert res["fitMape"] <= min(res["startFits"].values()) + 1e-12
    other = {**good, "theoriesOn": ["peckingOrder"]}  # calibrated on other theories: ignored
    assert refit_on_kept(engine, params, th, keys, points=3, sweeps=1, origins=origins, posterior=other)["start"] == "current"
    assert refit_on_kept(engine, params, th, keys, points=3, sweeps=1, origins=origins, posterior=None)["start"] == "current"


def test_caution_theories_always_kept():
    # Owner decision 2026-12-20: caution stays on even when switching it off improves validation.
    for name in ("realOptions", "caughtOut"):
        assert keep_theory(name, with_all=15.19, without=12.0)
        assert keep_theory(name, with_all=10.0, without=10.0)
    assert not keep_theory("regulatoryCapture", with_all=10.0, without=10.0)

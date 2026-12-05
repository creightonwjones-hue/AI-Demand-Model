"""`aidm ablate` and `aidm calibrate` (ports of scripts/engine/ablate.ts and calibrate.ts).

ablate — phase 4 calibration, theory ablation and backtest gate on a three-way split:
  1. coordinate search over the decision parameters (games-mode rolling backtest, target quarters to 2025Q2);
  2. ablation: each theory is kept only if switching it off worsens the 2025Q3–Q4 validation error by >= 0.5 points;
  3. gate: games mode must beat naive, drift, Holt, damped ETS and ARIMA on NVIDIA revenue, Data Center and hyperscaler capex, else the
     model stays on the phase 2 rules.
Writes config/engine-params.json, config/theories.json and data/build/ablation.json. Then run `npm run engine:baseline`.
"""
from __future__ import annotations

import datetime as dt
import json
import time
from pathlib import Path

from ..backtest.report import rolling_report
from ..backtest.scoring import ALL_ORIGINS, fit_rows, holdout_rows, objective
from ..engine import Engine
from ..jsonio import js_number, write_json
from .ablation import ablate, backtest_gate
from .search import calibrate_decisions, calibrate_grid, load_params

ROOT = Path(__file__).resolve().parents[3]
DECISION_KEYS = [
    "lambdaHyperscaler", "behindPenalty", "leverageCost", "qWeight", "empireWeight", "customChipCostRatio", "switchingCost",
    "lambdaDebtCloud", "collateralHaircut", "ocfMultiple", "demandGrowthSpread", "reputationCost", "distressFundingCost",
    "betaQuality", "scarcityPremium", "relationshipWeight", "investmentLeverage", "capacityCostPerUnit", "overcapacityCost",
    "kalmanQ", "kalmanR", "entryCost",
]
CALIBRATION_GRID = {"overExtrapolation": [1.0, 1.1, 1.2], "nvidiaAspQuarterlyGrowth": [0.02, 0.035, 0.05, 0.065]}


def _report(engine: Engine, params: dict, theories: dict) -> dict:
    return rolling_report(engine.backtest_paths(ALL_ORIGINS, theories, {k: v["value"] for k, v in params.items()}))


def run_ablate(engine: Engine) -> dict:
    today = dt.date.today().isoformat()
    label = f"calibrated {today}, games-mode fit 2023Q1–2025Q2"
    params = load_params()
    base = json.loads((ROOT / "config" / "theories.json").read_text())
    all_on = {"decisionsMode": "games", "theories": {k: {**v, "enabled": True} for k, v in base["theories"].items()}}
    t0 = time.time()
    rules_report = _report(engine, params, {**all_on, "decisionsMode": "rules"})
    before = _report(engine, params, all_on)
    print(f"rules: fit {objective(fit_rows(rules_report['rows'])):.1f}% holdout {objective(holdout_rows(rules_report['rows'])):.1f}%")
    print(f"games before calibration: fit {objective(fit_rows(before['rows'])):.1f}% holdout {objective(holdout_rows(before['rows'])):.1f}%")

    cal = calibrate_decisions(engine, params, DECISION_KEYS, all_on, points=5, sweeps=2)
    best = dict(cal["best"])
    changed = {}
    for k in DECISION_KEYS:
        old, new = params[k]["value"], best[k]["value"]
        if new != old:
            changed[k] = [old, new]
        best[k] = {**best[k], "source": f"{label} (was {js_number(old)}; prior: {params[k]['source']})" if new != old else params[k]["source"]}
    print(f"calibrated ({cal['tried']} runs): fit {cal['fitMape']:.1f}% holdout {cal['holdoutMape']:.1f}%", changed)

    rows = ablate(engine, best, all_on)
    kept = {"decisionsMode": "games", "theories": {k: {**v, "enabled": next(r for r in rows if r["theory"] == k)["kept"]}
                                                   for k, v in all_on["theories"].items()}}
    for r in rows:
        print(f"{r['theory']:<26} with {r['validationWith']:.2f} without {r['validationWithout']:.2f} {'KEPT' if r['kept'] else 'off'}")

    games_report = _report(engine, best, kept)
    gate = backtest_gate(games_report["summary"])
    mode = "games" if gate["pass"] else "rules"
    print(f"gate {'PASSED' if gate['pass'] else 'FAILED on ' + ', '.join(gate['failing'])} → decisionsMode {mode} ({time.time() - t0:.0f}s)")

    write_json(ROOT / "config" / "engine-params.json", best, indent=2, ascii_only=True)
    write_json(ROOT / "config" / "theories.json", {**kept, "decisionsMode": mode}, indent=2, ascii_only=True)
    out = {
        "computed": today,
        "calibration": {"keys": DECISION_KEYS, "changed": changed, "tried": cal["tried"], "fitMape": cal["fitMape"],
                        "holdoutMape": cal["holdoutMape"], "split": "fit ≤2025Q2, validation 2025Q3–Q4, test 2026"},
        "ablation": rows,
        "gate": {**gate, "decisionsMode": mode, "games": games_report["summary"], "rules": rules_report["summary"],
                 "gamesHoldoutMape": objective(holdout_rows(games_report["rows"])),
                 "rulesHoldoutMape": objective(holdout_rows(rules_report["rows"]))},
    }
    write_json(ROOT / "data" / "build" / "ablation.json", out, indent=2, ascii_only=True)
    return out


def run_calibrate(engine: Engine) -> dict:
    """Grid search over a few behavioural params (rules mode); writes the best values with a "calibrated" label."""
    label = "calibrated 2026-11-27, fit 2023Q1–2025Q4"
    params = load_params()
    t0 = time.time()
    res = calibrate_grid(engine, params, CALIBRATION_GRID)
    best = dict(res["best"])
    for k in CALIBRATION_GRID:
        was = params[k]
        best[k] = {**best[k], "source": f"{label} (was {js_number(was['value'])}; prior: {was['source']})"}
        print(f"{k}: {js_number(was['value'])} -> {js_number(best[k]['value'])}")
    print(f"fit MAPE {res['fitMape']:.1f}%, holdout MAPE {res['holdoutMape']:.1f}% ({res['tried']} combinations, {time.time() - t0:.0f}s)")
    write_json(ROOT / "config" / "engine-params.json", best, indent=2, ascii_only=True)
    return res

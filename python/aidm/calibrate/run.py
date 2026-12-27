"""`aidm ablate` and `aidm calibrate` (ports of scripts/engine/ablate.ts and calibrate.ts).

ablate — phase 4 calibration, theory ablation and backtest gate on a three-way split:
  1. coordinate search over the decision parameters (games-mode rolling backtest, target quarters to 2025Q2);
  2. ablation: each theory is kept only if switching it off worsens the 2025Q3–Q4 validation error by >= 0.5 points;
  3. refit: the decision parameters refitted on the kept theories (coordinate search from the better of the current
     values and the best particle of config/engine-param-posterior.json when it was calibrated on those theories);
  4. gate: games mode must beat naive, drift, Holt, damped ETS and ARIMA on NVIDIA revenue, Data Center and hyperscaler capex, else the
     model stays on the phase 2 rules.
Writes config/engine-params.json, config/theories.json and data/build/ablation.json. Then run `npm run engine:baseline`.
"""
from __future__ import annotations

import datetime as dt
import json
import time
from pathlib import Path

from ..backtest.report import rolling_report
from ..backtest.scoring import ALL_ORIGINS, fit_rows, holdout_rows, objective, validation_rows
from ..engine import Engine
from ..jsonio import js_number, write_json
from .ablation import ablate, backtest_gate, bust_check_applies
from .search import (bust_accept, calibrate_decisions, calibrate_grid, load_params, refit_on_kept, restraint_fit,
                     start_params, with_values)

ROOT = Path(__file__).resolve().parents[3]
DECISION_KEYS = [
    "lambdaHyperscaler", "behindPenalty", "leverageCost", "qWeight", "empireWeight", "customChipCostRatio", "switchingCost",
    "lambdaDebtCloud", "collateralHaircut", "ocfMultiple", "demandGrowthSpread", "reputationCost", "distressFundingCost",
    "betaQuality", "scarcityPremium", "relationshipWeight", "investmentLeverage", "capacityCostPerUnit", "overcapacityCost",
    "kalmanQ", "kalmanR", "entryCost",
    # restraint design §6: the caught-out weight and each firm's caution scale (shrunk toward 1); the waiting
    # premium's δ floor and cap stay fixed assumptions
    "caughtOutWeight", "cautionScaleMicrosoft", "cautionScaleAlphabet", "cautionScaleAmazon", "cautionScaleMeta",
]
CALIBRATION_GRID = {"overExtrapolation": [1.0, 1.1, 1.2], "nvidiaAspQuarterlyGrowth": [0.02, 0.035, 0.05, 0.065]}


def _report(engine: Engine, params: dict, theories: dict) -> dict:
    return rolling_report(engine.backtest_paths(ALL_ORIGINS, theories, {k: v["value"] for k, v in params.items()}))


def run_ablate(engine: Engine) -> dict:
    today = dt.date.today().isoformat()
    params = load_params()
    base = json.loads((ROOT / "config" / "theories.json").read_text())
    all_on = {"decisionsMode": "games", "theories": {k: {**v, "enabled": True} for k, v in base["theories"].items()}}
    t0 = time.time()
    rules_report = _report(engine, params, {**all_on, "decisionsMode": "rules"})
    before = _report(engine, params, all_on)
    print(f"rules: fit {objective(fit_rows(rules_report['rows'])):.1f}% holdout {objective(holdout_rows(rules_report['rows'])):.1f}%")
    print(f"games before calibration: fit {objective(fit_rows(before['rows'])):.1f}% holdout {objective(holdout_rows(before['rows'])):.1f}%")

    # Repeatable theory selection: the all-on calibration starts from the frozen reference values; recency-weighted
    # fit plus per-firm shrinkage; candidates whose bust path does not fall like past busts are rejected.
    reference = json.loads((ROOT / "config" / "engine-params-reference.json").read_text())
    start = start_params(params, reference, DECISION_KEYS)
    keys = engine.request("pipeline_keys", origins=[])
    ranges = json.loads((ROOT / "data" / "build" / "estimates.json").read_text())["busts"]["range"]
    # the bust check judges the configuration being fitted: all theories on here, the kept ones in the refit
    accept = bust_accept(engine, keys["latest"], keys["baselineStart"], ranges, all_on)
    cal = calibrate_decisions(engine, start, DECISION_KEYS, all_on, points=5, sweeps=2, fit_fn=restraint_fit, accept=accept)
    changed = {k: [params[k]["value"], cal["best"][k]["value"]] for k in DECISION_KEYS
               if cal["best"][k]["value"] != params[k]["value"]}
    print(f"calibrated ({cal['tried']} runs): fit {cal['fitMape']:.1f}% holdout {cal['holdoutMape']:.1f}%", changed)

    rows = ablate(engine, cal["best"], all_on)
    kept = {"decisionsMode": "games", "theories": {k: {**v, "enabled": next(r for r in rows if r["theory"] == k)["kept"]}
                                                   for k, v in all_on["theories"].items()}}
    for r in rows:
        print(f"{r['theory']:<26} with {r['validationWith']:.2f} without {r['validationWithout']:.2f} {'KEPT' if r['kept'] else 'off'}"
              + (f" ({r['note']})" if r.get("note") else ""))

    post_file = ROOT / "config" / "engine-param-posterior.json"
    posterior = json.loads(post_file.read_text()) if post_file.exists() else None
    ref = refit_on_kept(engine, cal["best"], kept, DECISION_KEYS, points=5, sweeps=2, posterior=posterior,
                        fit_fn=restraint_fit,
                        accept=bust_accept(engine, keys["latest"], keys["baselineStart"], ranges, kept) if bust_check_applies(kept) else None)
    if not bust_check_applies(kept):
        print("refit: no caution theory kept, so the bust check does not apply (nothing could make capex fall)")
    refit_changed = {k: [cal["best"][k]["value"], ref["best"][k]["value"]] for k in DECISION_KEYS
                     if ref["best"][k]["value"] != cal["best"][k]["value"]}
    print(f"refit on kept theories from {ref['start']} values ({ref['tried']} runs): fit {ref['fitMape']:.1f}% "
          f"holdout {ref['holdoutMape']:.1f}%", refit_changed)
    label = f"calibrated {today}, games-mode fit 2023Q1–2025Q2, refitted on the kept theories"
    best = dict(ref["best"])
    for k in DECISION_KEYS:
        old, new = params[k]["value"], best[k]["value"]
        best[k] = {**best[k], "source": f"{label} (was {js_number(old)}; prior: {params[k]['source']})" if new != old else params[k]["source"]}

    games_report = _report(engine, best, kept)
    gate = backtest_gate(games_report["summary"])
    mode = "games" if gate["pass"] else "rules"
    print(f"gate {'PASSED' if gate['pass'] else 'FAILED on ' + ', '.join(gate['failing'])} → decisionsMode {mode} ({time.time() - t0:.0f}s)")

    write_json(ROOT / "config" / "engine-params.json", best, indent=2, ascii_only=True)
    write_json(ROOT / "config" / "theories.json", {**kept, "decisionsMode": mode}, indent=2, ascii_only=True)
    out = {
        "computed": today,
        "calibration": {"keys": DECISION_KEYS, "changed": changed, "tried": cal["tried"], "rejectedByBustCheck": cal["rejected"],
                        "objective": "recency-weighted fit (half-life 4 quarters) + per-firm shrinkage", "start": "config/engine-params-reference.json",
                        "fitMape": cal["fitMape"],
                        "holdoutMape": cal["holdoutMape"], "split": "fit ≤2025Q2, validation 2025Q3–Q4, test 2026"},
        "ablation": rows,
        "refit": {"start": ref["start"], "startFits": ref["startFits"], "changed": refit_changed, "tried": ref["tried"],
                  "bustCheck": bust_check_applies(kept), "fitMape": ref["fitMape"], "holdoutMape": ref["holdoutMape"]},
        "gate": {**gate, "decisionsMode": mode, "games": games_report["summary"], "rules": rules_report["summary"],
                 "gamesHoldoutMape": objective(holdout_rows(games_report["rows"])),
                 "rulesHoldoutMape": objective(holdout_rows(rules_report["rows"]))},
    }
    write_json(ROOT / "data" / "build" / "ablation.json", out, indent=2, ascii_only=True)
    return out


CANDIDATE = ROOT / "config" / "refit-candidate.json"
REFIT_SWEEPS = 3
REFIT_ENGINES = 4
REFIT_PARTICLES = 12  # best particles of the last Bayesian run tried as starts
REFIT_STARTS = 2  # of those, how many are searched from, beside the current settings


def run_refit(engine: Engine) -> dict:
    """Refit the decision settings with the theory switches left exactly as they are. `ablate` would also switch off every
    theory that does not help on 2025Q3–Q4, which has no bust in it, so it cannot judge the bust theories.

    A coordinate search from one start gets stuck near it, so it is run from the current settings and from the best particles
    of config/engine-param-posterior.json. Each search is fitted on target quarters to 2025Q2; the winner among them is
    the one with the lowest 2025Q3–Q4 error. The 2026 error is reported, never used to choose.
    Writes a proposal, config/refit-candidate.json; the live settings change only with `apply_refit` (`aidm refit --apply`),
    after the behaviour tests have been run on it: a better backtest score says nothing about how a bust plays out."""
    today = dt.date.today().isoformat()
    params = load_params()
    theories = json.loads((ROOT / "config" / "theories.json").read_text())
    keys = engine.request("pipeline_keys", origins=[])
    ranges = json.loads((ROOT / "data" / "build" / "estimates.json").read_text())["busts"]["range"]
    post_file = ROOT / "config" / "engine-param-posterior.json"
    particles = sorted(json.loads(post_file.read_text())["particles"], key=lambda q: q["distance"]) if post_file.exists() else []
    fit_error = lambda e, p: restraint_fit(_report(e, p, theories)["rows"], p)
    engines = [engine] + [Engine().__enter__() for _ in range(REFIT_ENGINES - 1)]
    searches = []
    try:
        checked = bust_check_applies(theories)
        pool = [(e, bust_accept(e, keys["latest"], keys["baselineStart"], ranges, theories) if checked else None) for e in engines]
        accept = pool[0][1]
        starts = [with_values(params, {k: v for k, v in q["values"].items() if k in DECISION_KEYS}) for q in particles[:REFIT_PARTICLES]]
        scored = sorted(((fit_error(engine, p), i) for i, p in enumerate(starts) if accept is None or accept(p)))[:REFIT_STARTS]
        for name, start in [("current", params)] + [(f"posterior {i + 1}", starts[i]) for _, i in scored]:
            best, start_fit = start, fit_error(engine, start)
            tried = rejected = 0
            for _ in range(REFIT_SWEEPS):  # or until a whole pass over the settings changes nothing
                res = calibrate_decisions(engine, best, DECISION_KEYS, theories, points=5, sweeps=1, fit_fn=restraint_fit,
                                          accept=accept, pool=pool)
                tried, rejected = tried + res["tried"], rejected + res["rejected"]
                settled = all(res["best"][k]["value"] == best[k]["value"] for k in DECISION_KEYS)
                best = res["best"]
                if settled:
                    break
            rows = _report(engine, best, theories)["rows"]
            searches.append({"start": name, "startFit": start_fit, "fitMape": res["fitMape"], "validationMape": objective(validation_rows(rows)),
                             "holdoutMape": objective(holdout_rows(rows)), "tried": tried, "rejected": rejected, "best": best})
            print(f"from {name}: fit {start_fit:.2f} → {res['fitMape']:.2f}, 2025Q3–Q4 {searches[-1]['validationMape']:.2f}, "
                  f"2026 {searches[-1]['holdoutMape']:.2f} ({tried} runs, {rejected} rejected by the bust check)", flush=True)
    finally:
        for e in engines[1:]:
            e.close()
    win = min(searches, key=lambda s: s["validationMape"])
    best = win["best"]
    changed = {k: [params[k]["value"], best[k]["value"]] for k in DECISION_KEYS if best[k]["value"] != params[k]["value"]}
    gate = backtest_gate(_report(engine, best, theories)["summary"])
    print(f"proposed: from {win['start']}; gate {'passed' if gate['pass'] else 'FAILED on ' + ', '.join(gate['failing'])}", changed)
    out = {"computed": today, "start": win["start"], "changed": changed, "bustCheck": checked, "gate": gate,
           "searches": [{k: v for k, v in s.items() if k != "best"} for s in searches]}
    write_json(CANDIDATE, out, indent=2, ascii_only=True)
    return out


def apply_refit() -> dict:
    """Put the proposal of the last refit into config/engine-params.json. Refused when the live settings are no longer the
    ones it was measured against."""
    cand, params = json.loads(CANDIDATE.read_text()), load_params()
    if not cand["gate"]["pass"]:
        raise ValueError("the refit did not pass the backtest gate")
    for k, (old, new) in cand["changed"].items():
        if params[k]["value"] != old:
            raise ValueError(f"{k} is {params[k]['value']}, but the refit started from {old}: run the refit again")
        params[k] = {**params[k], "value": new, "source": f"calibrated {cand['computed']}, games-mode fit 2023Q1–2025Q2, theory "
                                                          f"switches unchanged (was {js_number(old)}; prior: {params[k]['source']})"}
    write_json(ROOT / "config" / "engine-params.json", params, indent=2, ascii_only=True)
    return params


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

"""`aidm backtest`: the rolling backtest for the shipped configuration and the rules reference, written to
data/build/backtest.json and backtest-rules.json exactly as scripts/engine/run-baseline.ts wrote them."""
from __future__ import annotations

import json
from pathlib import Path

from ..engine import Engine
from ..jsonio import write_json
from .report import rolling_report
from .scoring import ALL_ORIGINS, fit_rows, holdout_rows, objective

ROOT = Path(__file__).resolve().parents[3]


def run_backtest(engine: Engine) -> dict:
    theories = json.loads((ROOT / "config" / "theories.json").read_text())
    rules = {**theories, "decisionsMode": "rules"}
    report = rolling_report(engine.backtest_paths(ALL_ORIGINS, theories))
    rules_report = rolling_report(engine.backtest_paths(ALL_ORIGINS, rules))
    fit, holdout = objective(fit_rows(report["rows"])), objective(holdout_rows(report["rows"]))
    out = {**report, "decisionsMode": theories["decisionsMode"],
           "calibration": {"fitMape": fit, "holdoutMape": holdout, "overfitWarning": holdout > 2 * fit}}
    write_json(ROOT / "data" / "build" / "backtest.json", out, indent=2, ascii_only=True)
    write_json(ROOT / "data" / "build" / "backtest-rules.json", {"rows": rules_report["rows"], "summary": rules_report["summary"]},
               indent=2, ascii_only=True)
    print(f"backtest: fit {fit:.1f}% holdout {holdout:.1f}% ({theories['decisionsMode']} mode)")
    return out

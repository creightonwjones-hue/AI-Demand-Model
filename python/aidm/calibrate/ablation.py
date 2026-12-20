"""Theory ablation and the backtest gate (port of src/engine/ablation.ts).

Each theory is kept only if switching it off worsens the 2025Q3–Q4 validation error by at least ABLATION_MIN_GAIN
points; 2026 is left for the gate. The gate: games mode must beat the naive, drift, Holt, damped-ETS and ARIMA
benchmarks on NVIDIA revenue, Data Center and hyperscaler capex, else the model stays on the phase 2 rules."""
from __future__ import annotations

from ..backtest.scoring import ALL_ORIGINS, objective, validation_rows
from ..engine import Engine
from .search import score

ABLATION_MIN_GAIN = 0.5  # percentage points of validation MAPE
# Restraint design §6: 2023–25 cannot show what caution is worth. The design's reversed test (drop only if switching off
# improves validation by ABLATION_MIN_GAIN) dropped both, leaving Microsoft and Meta at +30% in 72–83% of quarters; the
# owner decided 2026-12-20 that these are always kept (the owner can switch them off).
CAUTION_THEORIES = {"realOptions", "caughtOut"}
# Politics design 2026-12-19 §6: state and federal data-centre politics barely existed before 2025, so validation cannot
# test these; they are reported "not testable on history" and kept on (the owner can switch them off).
POLITICS_THEORIES = {"voterPressure", "interestGroups", "stateCompetition", "policyDiffusion", "vetoPlayers"}


def bust_check_applies(theories: dict) -> bool:
    """The bust check needs a caution theory: without realOptions or caughtOut nothing makes capex fall, so no setting
    could pass and the check would reject every candidate (restraint Task 10 ruling)."""
    return any(theories["theories"].get(k, {}).get("enabled") for k in CAUTION_THEORIES)


def history_note(name: str) -> str | None:
    if name in POLITICS_THEORIES:
        return "not testable on history"
    if name in CAUTION_THEORIES:
        return "kept by owner decision (2026-12-20)"
    return None


def keep_theory(name: str, with_all: float, without: float) -> bool:
    if name in POLITICS_THEORIES or name in CAUTION_THEORIES:
        return True
    return without - with_all >= ABLATION_MIN_GAIN
GATE_TARGETS = ["nvidiaRevenue", "nvidiaDataCenter", "hyperscalerCapex"]


def ablate(engine: Engine, params: dict, theories: dict, origins: list[str] | None = None) -> list[dict]:
    origins = origins or ALL_ORIGINS
    run = lambda th: objective(validation_rows(score(engine, params, origins, th)))
    with_all = run(theories)
    rows = []
    for name, t in theories["theories"].items():
        without = run({**theories, "theories": {**theories["theories"], name: {**t, "enabled": False}}})
        row = {"theory": name, "validationWith": with_all, "validationWithout": without, "kept": keep_theory(name, with_all, without)}
        if history_note(name):
            row["note"] = history_note(name)
        rows.append(row)
    return rows


def backtest_gate(summary: dict) -> dict:
    failing = [t for t in GATE_TARGETS if not (summary.get(t) or {}).get("beatsAllBenchmarks")]
    return {"pass": not failing, "failing": failing}

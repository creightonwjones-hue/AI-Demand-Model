"""Error scores and the fit / validation / test splits (port of src/engine/calibrate.ts)."""
from __future__ import annotations

FIT_ORIGINS = ["2023Q1", "2023Q2", "2023Q3", "2023Q4", "2024Q1", "2024Q2", "2024Q3", "2024Q4", "2025Q1", "2025Q2"]
ALL_ORIGINS = [*FIT_ORIGINS, "2025Q3", "2025Q4", "2026Q1", "2026Q2"]
SCORED = ["nvidiaRevenue", "nvidiaDataCenter", "hyperscalerCapex"]  # Anthropic has no quarterly actuals yet


def mape(rows: list[dict], key: str) -> float:
    """Mean absolute percentage error of `key` against the actuals; NaN with no rows."""
    if not rows:
        return float("nan")
    total = 0.0
    for r in rows:
        total += abs(r[key] - r["actual"]) / abs(r["actual"])
    return total / len(rows) * 100


def objective(rows: list[dict]) -> float:
    """Mean over the scored targets of each target's model MAPE (percent); NaN when no row qualifies."""
    per = [mape(rs, "model") for t in SCORED if (rs := [r for r in rows if r["target"] == t])]
    if not per:
        return float("nan")
    total = 0.0
    for x in per:
        total += x
    return total / len(per)


def _qn(q: str) -> int:
    return int(q[:4]) * 4 + int(q[5]) - 1


def weighted_objective(rows: list[dict], last: str = "2025Q2", half_life: float = 4) -> float:
    """Like `objective`, but recent backtest origins count more (restraint design §6): each row is weighted
    0.5^(quarters from its origin to `last` / half_life). Used by calibration and the ABC distance only; the gate and
    the reports keep `objective`."""
    per = []
    for t in SCORED:
        rs = [r for r in rows if r["target"] == t]
        if not rs:
            continue
        w = [0.5 ** ((_qn(last) - _qn(r["origin"])) / half_life) for r in rs]
        per.append(sum(wi * abs(r["model"] - r["actual"]) / abs(r["actual"]) for wi, r in zip(w, rs)) / sum(w) * 100)
    return sum(per) / len(per) if per else float("nan")


def fit_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r["origin"] in FIT_ORIGINS and r["quarter"] <= "2025Q4"]


def holdout_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r["quarter"] >= "2026Q1"]


def decision_fit_rows(rows: list[dict]) -> list[dict]:
    """Phase 4 three-way split: decision parameters fitted on target quarters up to 2025Q2."""
    return [r for r in rows if r["origin"] in FIT_ORIGINS and r["quarter"] <= "2025Q2"]


def validation_rows(rows: list[dict]) -> list[dict]:
    """Theories are chosen on 2025Q3–Q4; 2026 is kept for the gate."""
    return [r for r in rows if "2025Q3" <= r["quarter"] <= "2025Q4"]

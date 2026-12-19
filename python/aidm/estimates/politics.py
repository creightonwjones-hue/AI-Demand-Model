"""Politics estimates (design 2026-12-19 §5.3, §8): each power region's data-centre load split over its states, and the
quarterly chance that a planned project is blocked or delayed locally, set from Data Center Watch. Called by
build_estimates; read by politicsEstimate in src/engine/estimates.ts."""
from __future__ import annotations

from .restraint import FIRMS, _known, qnum

DCW_USD = "dc-opposition-usd-dcw"


def _latest(series: dict, sid: str, as_of: str) -> float | None:
    s = series.get(sid)
    pts = [p for p in (s or {}).get("points", []) if p["asKnownAt"] <= as_of]
    return pts[-1]["value"] if pts else None


def state_shares(series: dict, states: list[str], config: dict, as_of: str) -> dict[str, dict[str, float]]:
    """Region → state → share of the region's data-centre load (shares sum to 1; empty where no model state)."""
    load = {st: _latest(series, f"dc-load-share-{st.lower()}", as_of) for st in states}
    load = {st: v for st, v in load.items() if v}

    def split(members):
        tot = sum(load.get(st, 0) for st in members)
        return {st: load[st] / tot for st in members if st in load} if tot > 0 else {}
    out = {region: split(members) for region, members in config["regions"].items()}
    out["us-other"] = split(sorted(load))
    return out


def local_risk(blocked: list[tuple[str, float]], annual_capex: float, pipeline_years: float, delay_quarters: int) -> dict:
    """Share of planned projects (by value) blocked or delayed per quarter = mean quarterly DCW blocked-or-delayed value ÷
    the planned pipeline, taken as `pipeline_years` of four-firm capex. DCW gives no block/delay split: 50/50."""
    if not blocked:
        return {"blockPerQuarter": 0, "delayPerQuarter": 0, "delayQuarters": delay_quarters, "n": 0,
                "method": "no Data Center Watch data yet: no local blocks or delays"}
    if annual_capex <= 0:
        raise ValueError("local risk: no capex known to measure the pipeline against")
    rate = sum(v for _, v in blocked) / len(blocked) / (annual_capex * pipeline_years)
    quarters = ", ".join(d for d, _ in blocked)
    return {"blockPerQuarter": rate / 2, "delayPerQuarter": rate / 2, "delayQuarters": delay_quarters, "n": len(blocked),
            "method": (f"Data Center Watch blocked-or-delayed US$ (mean of {len(blocked)} quarter(s): {quarters}) ÷ a planned "
                       f"pipeline of {pipeline_years:g} years of the four hyperscalers' capex (${annual_capex / 1e9:,.0f}B a year); "
                       f"split 50/50 between block and delay (assumption: Data Center Watch gives no split); a delay lasts "
                       f"{delay_quarters} quarters (assumption)")}


def estimate(politics: dict, series_list: list[dict], facts: list[dict], config: dict, as_of: str,
             pipeline_years: float, delay_quarters: int) -> dict:
    series = {s["id"]: s for s in series_list}
    pts = [p for p in series.get(DCW_USD, {}).get("points", []) if p["asKnownAt"] <= as_of]
    blocked: list[tuple[str, float]] = []
    annual = 0.0
    if pts:
        last = qnum(f"{pts[-1]['date'][:4]}Q{(int(pts[-1]['date'][5:7]) - 1) // 3 + 1}")
        blocked = [(p["date"], p["value"]) for p in pts
                   if last - qnum(f"{p['date'][:4]}Q{(int(p['date'][5:7]) - 1) // 3 + 1}") < 4]
        for f in FIRMS:
            annual += sum(v for _, v, _ in _known(facts, f, "capex", as_of)[-4:])
    return {"stateShares": state_shares(series, politics["states"], config, as_of),
            "localRisk": local_risk(blocked, annual, pipeline_years, delay_quarters)}

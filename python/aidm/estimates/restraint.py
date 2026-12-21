"""Restraint estimates (design 2026-12-19): demand σ and drift and investor reaction per firm and as-of date, and the
shapes of past busts, from the build files. Called by build_estimates."""
from __future__ import annotations

import json
from pathlib import Path

import csv

from . import busts, demand, equity, investor

FIRMS = ["microsoft", "alphabet", "amazon", "meta"]
SEGMENT = "AI demand proxy"


def qnum(q: str) -> int:
    return int(q[:4]) * 4 + int(q[5]) - 1


def _known(facts: list[dict], firm: str, metric: str, as_of: str, segment: str | None = None) -> list[tuple[int, float, str]]:
    """Per quarter, the latest vintage known at as_of: [quarter number, value, tag]."""
    best: dict[str, dict] = {}
    for f in facts:
        if f["entityId"] != firm or f["metric"] != metric or f["asKnownAt"] > as_of:
            continue
        if segment is not None and f.get("segment") != segment:
            continue
        if segment is None and f.get("segment"):
            continue
        if f["quarter"] not in best or f["asKnownAt"] >= best[f["quarter"]]["asKnownAt"]:
            best[f["quarter"]] = f
    return sorted((qnum(q), f["value"], f.get("tag", "")) for q, f in best.items())


def firm_series(facts: list[dict], firm: str, as_of: str) -> list[tuple[int, float, str]]:
    seg = _known(facts, firm, "segmentRevenue", as_of, SEGMENT)
    return seg if seg else _known(facts, firm, "revenue", as_of)


def capex_first_reported(facts: list[dict], firm: str) -> list[tuple[str, str, float]]:
    first: dict[str, dict] = {}
    for f in facts:
        if f["entityId"] == firm and f["metric"] == "capex" and not f.get("segment"):
            if f["quarter"] not in first or f["asKnownAt"] < first[f["quarter"]]["asKnownAt"]:
                first[f["quarter"]] = f
    return [(q, first[q]["asKnownAt"], first[q]["value"]) for q in sorted(first)]


def restraint_estimates(build_dir: Path, dates: list[str], lab_points: dict[str, list]) -> dict:
    facts = json.loads((build_dir / "financials.json").read_text())
    series = {s["id"]: s for s in json.loads((build_dir / "series.json").read_text())}
    raw = build_dir.parent / "raw" / "prices"
    closes = lambda name: {r["date"]: r["adjclose"] for r in json.loads((raw / f"{name}.json").read_text())["closes"]} \
        if (raw / f"{name}.json").exists() else {}
    index = closes("sp500")
    events = {}
    for f in FIRMS:
        rel = json.loads((raw / f"{f}-earnings.json").read_text())["dates"] if (raw / f"{f}-earnings.json").exists() else []
        events[f] = investor.events_for(closes(f), index, rel, capex_first_reported(facts, f)) if index else []
    # Cloud equity-raise design 2026-12-20: share-price drop on equity raises, pooled over the listed borrowing-funded clouds.
    raises_csv = build_dir.parent / "manual" / "equity-raises.csv"
    raises = list(csv.DictReader(raises_csv.open())) if raises_csv.exists() else []
    eq_events = equity.events_for(raises, {f: closes(f) for f in {r["entity_id"] for r in raises}}, index) if index else []
    out_d, out_i = {}, {}
    for d in dates:
        out_d[d], out_i[d] = {}, {}
        for f in FIRMS:
            pts = firm_series(facts, f, d)
            last_q = pts[-1][0] if pts else qnum(f"{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}") - 1
            out_d[d][f] = demand.estimate(pts, lab_points.get(d, []), last_q)
            out_i[d][f] = investor.estimate(events[f], d)
    return {"demand": out_d, "investor": out_i, "equity": {d: equity.estimate(eq_events, d) for d in dates},
            "busts": busts.bust_shapes(series)}

"""`aidm data build`: every data/build file from the committed inputs (port of scripts/data/build-all.ts), then the
engine's estimates (aidm estimates). Byte-identical to the TypeScript build it replaced."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from ..jsonio import write_json
from . import schema
from .jsutil import collate_key
from .loaders import (build_fx_table, coverage_report, fred_to_series, load_deals, load_entities, load_manual_financials,
                      load_manual_series, load_sites)
from .politics import build_politics
from .quarters import quarter_range
from .segments import segment_facts
from .xbrl import extract_quarterly, load_metric_map

FROM = "2022Q1"
PHASE4_FILES = ["deal-realisation", "export-policy-events", "policy-drivers", "lab-quality", "lab-prices", "ai-vendor-share",
                "compute-per-task", "construction-delays", "power"]
FRED_KINDS = ["condition", "indicator", "consensus", "guidance", "bust"]


def _step(file: str, fn):
    """Run a build step; any failure names the file being built."""
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 — re-raised with the file named
        raise RuntimeError(f"{file}: {e}") from e


def _read(root: Path, rel: str) -> str:
    p = root / rel
    if not p.exists():
        raise FileNotFoundError(f"{rel}: file not found")
    return p.read_text(encoding="utf-8")


def build_all(root: Path) -> dict:
    out_dir = root / "data" / "build"
    entities = _step("config/entities.json", lambda: load_entities(root / "config" / "entities.json"))
    metric_map = _step("config/sec-metrics.json", lambda: load_metric_map(root / "config" / "sec-metrics.json"))

    # FRED
    def fred_cfg():
        cfg = json.loads(_read(root, "config/fred-series.json"))
        for c in cfg:
            if not (isinstance(c.get("id"), str) and isinstance(c.get("lagDays"), (int, float)) and c.get("kind") in FRED_KINDS):
                raise ValueError(f"invalid FRED config entry {c}")
        return cfg
    cfg = _step("config/fred-series.json", fred_cfg)
    manifest = _step("data/raw/fred/manifest.json", lambda: json.loads(_read(root, "data/raw/fred/manifest.json")))

    def one_fred(c):
        if c["id"] not in manifest["series"]:
            raise ValueError(f"series {c['id']} missing from data/raw/fred/manifest.json (no retrieval date)")
        return fred_to_series(c["id"], _read(root, f"data/raw/fred/{c['id']}.csv"),
                              {"name": c["name"], "unit": c["unit"], "kind": c["kind"], "lagDays": c["lagDays"], "retrieved": manifest["series"].get(c["id"], {}).get("retrieved", manifest["retrieved"])})
    fred = [_step(f"data/raw/fred/{c['id']}.csv", lambda c=c: one_fred(c)) for c in cfg]
    by_id = {s["id"]: s for s in fred}

    def fx_table():
        def get(i):
            if i not in by_id:
                raise ValueError(f"FX series {i} not in config/fred-series.json")
            return by_id[i]
        return build_fx_table(get("DEXTAUS"), get("DEXKOUS"), get("DEXUSEU"))
    fx = _step("data/manual/financials.csv", fx_table)

    # Facts: SEC XBRL + manual
    facts: list[dict] = []
    for e in [e for e in entities if e["xbrl"]]:
        f = f"data/raw/sec/{e['ticker']}_companyfacts.json"
        facts.extend(_step(f, lambda f=f, e=e: extract_quarterly(json.loads(_read(root, f)), e, metric_map)))
        seg = f"data/raw/sec/{e['ticker']}_segments.json"
        if (root / seg).exists():
            facts.extend(_step(seg, lambda seg=seg, e=e: segment_facts(json.loads(_read(root, seg)), e)))
    facts.extend(_step("data/manual/financials.csv", lambda: load_manual_financials(_read(root, "data/manual/financials.csv"), entities, fx)))
    _step("financials (all facts)", lambda: [schema.fact(x) for x in facts])
    known = {e["id"] for e in entities}
    for f in facts:
        if f["entityId"] not in known:
            raise RuntimeError(f"financials: fact for unknown entity {f['entityId']}")

    latest = FROM
    for f in facts:
        if f["quarter"] > latest:
            latest = f["quarter"]
    window = set(quarter_range(FROM, latest))
    in_window = sorted([f for f in facts if f["quarter"] in window], key=lambda f: (
        collate_key(f["entityId"]), collate_key(f["metric"]), collate_key(f.get("segment", "")), collate_key(f["quarter"]), collate_key(f["asKnownAt"])))

    # Series: FRED + manual
    manual = [s for name in ["series", *PHASE4_FILES] for s in _step(f"data/manual/{name}.csv", lambda name=name: load_manual_series(_read(root, f"data/manual/{name}.csv")))]
    series = [*fred, *manual]
    ids: set[str] = set()
    for s in series:
        if s["id"] in ids:
            raise RuntimeError(f"data/manual/series.csv: series id {s['id']} duplicates a FRED series")
        ids.add(s["id"])
        _step(f"series {s['id']}", lambda s=s: schema.series(s))

    deals = _step("data/deals/deals.json", lambda: load_deals(root / "data" / "deals" / "deals.json", entities))
    regions = _step("config/power-regions.json", lambda: json.loads(_read(root, "config/power-regions.json"))["regions"])
    sites = sorted(_step("data/manual/sites.csv", lambda: load_sites(_read(root, "data/manual/sites.csv"), known, {r["id"] for r in regions})),
                   key=lambda s: (collate_key(s["siteId"]), collate_key(s["asKnownAt"])))
    politics = _step("data/manual/politics.csv", lambda: build_politics(_read(root, "data/manual/politics.csv"), series))
    reporting = {f["entityId"] for f in in_window}
    coverage = coverage_report([e for e in entities if e["xbrl"] or e["id"] in reporting], in_window, FROM, latest)

    unverified = lambda fs: sum(1 for f in fs if f["source"]["status"] == "unverified")
    now = dt.datetime.now(dt.timezone.utc)
    out_manifest = {
        "builtAt": now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z",
        "counts": {"entities": len(entities), "facts": len(in_window), "factsAllQuarters": len(facts), "series": len(series),
                   "seriesPoints": sum(len(s["points"]) for s in series), "deals": len(deals), "sites": len({s["siteId"] for s in sites}),
                   "coverageRows": len(coverage)},
        "unverifiedCounts": {"facts": unverified(in_window),
                             "deals": sum(1 for d in deals for s in d["sources"] if s["status"] == "unverified"),
                             "seriesPoints": sum(1 for s in manual for p in s["points"] if (p.get("source") or {}).get("status") == "unverified")},
        "window": {"from": FROM, "to": latest},
        "zeroValueFacts": [{"entityId": f["entityId"], "metric": f["metric"], "quarter": f["quarter"], "asKnownAt": f["asKnownAt"]}
                           for f in in_window if f["value"] == 0],
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, obj in [("entities", entities), ("financials", in_window), ("series", series), ("deals", deals), ("sites", sites),
                      ("politics", politics), ("coverage", coverage), ("manifest", out_manifest)]:
        write_json(out_dir / f"{name}.json", obj)
    print(f"Build window {FROM}..{latest}")
    print("Counts:", json.dumps(out_manifest["counts"]))
    print("Unverified:", json.dumps(out_manifest["unverifiedCounts"]))
    print(f"Zero-valued facts (reported, not failed): {len(out_manifest['zeroValueFacts'])}")
    return out_manifest

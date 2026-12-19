# Step P Task 7: checks on the committed input files, read with the Python loaders (ports of the data-file parts of
# tests/series, manual-financials, verification and data/phase4-data tests).
import calendar
import json
import re

import pytest

from aidm.data.csvjs import parse_csv
from aidm.data.loaders import fred_to_series, load_deals, load_entities, load_manual_financials, load_manual_series
from conftest import ROOT

read = lambda rel: (ROOT / rel).read_text(encoding="utf-8")
SERIES_HEADER = "series_id,name,unit,provider,kind,date,value,as_known_at,source_url,source_title,retrieved,status"
FIN_HEADER = "entity_id,metric,segment,period_start,period_end,value,currency,as_known_at,source_url,source_title,retrieved,status"
ENTITIES = load_entities(ROOT / "config" / "entities.json")
MANUAL = load_manual_series(read("data/manual/series.csv"))
SERIES_ROWS = parse_csv(read("data/manual/series.csv"))
DEALS = load_deals(ROOT / "data" / "deals" / "deals.json", ENTITIES)
USD_ONLY = {"TWD": [], "KRW": [], "EUR": []}


# ---- data/manual/series.csv
def test_series_csv_loads_and_keeps_providers_separate():
    assert ",".join(SERIES_ROWS[0].keys()) == SERIES_HEADER
    ids = {s["id"] for s in MANUAL}
    for i in ["cds5y-oracle-spgmi", "cds5y-oracle-ice", "cds5y-coreweave-spgmi", "gpu-rent-h100-reserved-semianalysis",
              "gpu-rent-h100-spot-silicondata", "gpu-rent-h100-ornn-ocpi", "guidance-capex-microsoft-cy2026"]:
        assert i in ids
    last = next(s for s in MANUAL if s["id"] == "cds5y-oracle-spgmi")["points"][-1]
    assert (last["date"], last["value"]) == ("2026-11-25", 356)


def test_ornn_ocpi_points_apart_from_unstated_index():
    ornn = [s for s in MANUAL if s["provider"] == "Ornn"]
    assert sorted(s["id"] for s in ornn) == ["gpu-rent-a100-ornn-ocpi", "gpu-rent-b200-ornn-ocpi", "gpu-rent-b200-ornn-tunguz",
                                            "gpu-rent-h100-ornn-cloudzero", "gpu-rent-h100-ornn-ocpi", "gpu-rent-h200-ornn-ocpi"]
    for s in ornn:
        ocpi = s["id"].endswith("-ocpi")
        assert ("(Ornn OCPI)" in s["name"]) == ocpi, s["id"]
        for p in s["points"]:
            assert bool(re.search("OCPI", (p.get("source") or {}).get("title", ""))) == ocpi, (s["id"], p["date"])


def test_series_csv_no_look_ahead():
    at = lambda sid, date: next(r for r in SERIES_ROWS if r["series_id"] == sid and r["date"] == date)["as_known_at"]
    assert at("cds5y-oracle-spgmi", "2026-10-08") == "2026-10-15"
    assert at("cds5y-oracle-ice", "2026-03-27") == "2026-07-17"
    assert at("cds5y-coreweave-ice", "2026-10-15") == "2026-10-22"
    assert at("cds5y-softbank-tvdelmarva", "2026-10-15") == "2026-11-25"
    assert at("gpu-rent-h100-spot-silicondata", "2025-12-09") == "2026-10-24"
    for g in ["b200", "h200", "h100", "a100"]:
        assert at(f"gpu-rent-{g}-ornn-ocpi", "2026-10-11") == "2026-10-25"
    assert at("gpu-rent-h100-reserved-semianalysis", "2025-10-01") == "2026-03-31"
    assert at("gpu-rent-b200-ornn-tunguz", "2026-03-01") == "2026-04-30"
    month_only = [r for r in SERIES_ROWS if re.search(r"date given as [A-Z][a-z]{2} \d{4} only|year to [A-Z][a-z]{2} \d{4}", r["source_title"])]
    assert len(month_only) >= 16
    for r in month_only:
        y, m = int(r["date"][:4]), int(r["date"][5:7])
        assert r["date"].endswith("-01") and r["as_known_at"] >= f"{y}-{m:02d}-{calendar.monthrange(y, m)[1]:02d}", (r["series_id"], r["date"])


# ---- data/raw/fred
FRED = json.loads(read("config/fred-series.json"))
fred = lambda i: fred_to_series(i, read(f"data/raw/fred/{i}.csv"), {**next(c for c in FRED if c["id"] == i), "retrieved": "2026-11-26"})


def test_fred_raw_files():
    busts = ["A937RC1Q027SBEA", "C275RC1A027NBEA", "E318RC1Q027SBEA"]  # past busts (restraint design 2026-12-19 §6)
    assert sorted(c["id"] for c in FRED) == sorted(["AAA10Y", "BAA10Y", "BAMLC0A0CM", "BAMLH0A0HYM2", "DEXKOUS", "DEXTAUS",
                                                    "DEXUSEU", "DFF", "DGS10", "RAMPAIALL", "SOFR", "SP500", "VIXCLS", *busts])
    for c in FRED:
        expected = (455 if c["id"].endswith("A027NBEA") else 120) if c["id"] in busts else \
            45 if c["id"] == "RAMPAIALL" else 7 if c["id"].startswith("DEX") else 1
        assert c["lagDays"] == expected, c["id"]
        s = fred(c["id"])
        assert s["points"] and all(p["asKnownAt"] > p["date"] for p in s["points"])
    assert fred("BAA10Y")["points"][0]["date"] < "2022-01-01" and fred("AAA10Y")["points"][0]["date"] < "2022-01-01"
    assert fred("RAMPAIALL")["points"][-1]["date"] >= "2026-10-01"


# ---- data/manual/financials.csv
FIN_TEXT = read("data/manual/financials.csv")


def test_financials_header_and_nvidia_split():
    assert FIN_TEXT.split("\n")[0] == FIN_HEADER
    rows = "\n".join(l for i, l in enumerate(FIN_TEXT.split("\n")) if i == 0 or l.startswith("nvidia,"))
    facts = load_manual_financials(rows, ENTITIES, USD_ONLY)
    seg = lambda s: next(f["value"] for f in facts if f.get("segment") == s and f["quarter"] == "2026Q3")
    assert seg("Data Center - Hyperscale") == 60_136_000_000
    assert seg("Data Center - AI Clouds, Industrial & Enterprise") == 47_474_000_000


def test_sub_segments_name_their_parent_and_add_up_per_vintage():
    rows = "\n".join(l for i, l in enumerate(FIN_TEXT.split("\n")) if i == 0 or ",USD," in l)
    segs = [f for f in load_manual_financials(rows, ENTITIES, USD_ONLY) if f.get("segment")]
    subs = [f for f in segs if " - " in f["segment"]]
    assert subs
    for sub in subs:
        parent = sub["segment"].split(" - ")[0]
        assert f"parentSegment: {parent}" in sub["source"]["title"]
        p = next(f for f in segs if f["entityId"] == sub["entityId"] and f["quarter"] == sub["quarter"] and f["segment"] == parent)
        total = 0
        for f in subs:
            if f["entityId"] == sub["entityId"] and f["quarter"] == sub["quarter"] and f["asKnownAt"] == sub["asKnownAt"] and f["segment"].startswith(f"{parent} - "):
                total += f["value"]
        assert total == p["value"]


# ---- verification log
LOG = read("data/verification/2026-11-verification.md")
slug = lambda s: re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", s.lower()))


def test_verification_log_sections():
    sections = [s for s in re.split(r"^## ", LOG, flags=re.M)[1:] if re.match(r"^Item \d+", s)]
    assert len(sections) >= 10
    for s in sections:
        for pat in [r"\*\*Claim\*\*", r"\*\*Where checked\*\*", r"\*\*Result\*\*: (confirmed|corrected|not found|not checked — time)", r"\*\*Records updated\*\*"]:
            assert re.search(pat, s), s.split("\n")[0]


def test_verification_log_references_only_existing_records():
    ids = re.findall(r"`id:([^`\s]+)`", LOG)
    assert ids
    fin = [".".join([r["entity_id"], r["metric"], r["period_end"], *([slug(r["segment"])] if r["segment"] else [])]) for r in parse_csv(FIN_TEXT)]
    known = {*(d["id"] for d in DEALS), *(s["id"] for s in MANUAL), *fin}
    for i in ids:
        assert i in known, i


def test_primary_filing_only_with_sec_urls():
    sec = re.compile(r"^https://www\.sec\.gov/")
    for d in DEALS:
        if any(s["status"] == "primary-filing" for s in d["sources"]):
            assert any(s["status"] == "primary-filing" and sec.match(s["url"]) for s in d["sources"]), d["id"]
    for s in MANUAL:
        for p in s["points"]:
            if (p.get("source") or {}).get("status") == "primary-filing":
                assert sec.match(p["source"]["url"]), s["id"]
    for r in parse_csv(FIN_TEXT):
        if r["status"] == "primary-filing":
            assert sec.match(r["source_url"])


def test_nvidia_guarantee_exposure_points():
    point = lambda sid: next(p for p in next(s for s in MANUAL if s["id"] == sid)["points"] if p["date"] == "2026-07-26")
    expected = {"nvidia-guarantees-total-10q": 108.5e9, "nvidia-guarantees-sbenergy-10q": 105e9, "nvidia-guarantees-aicloud-lps-10q": 3.5e9}
    for sid, value in expected.items():
        p = point(sid)
        assert (p["value"], p["asKnownAt"], p["source"]["status"]) == (value, "2026-08-26", "primary-filing")
        assert re.match(r"^https://www\.sec\.gov/.*nvda-20260726\.htm$", p["source"]["url"])
    assert expected["nvidia-guarantees-sbenergy-10q"] + expected["nvidia-guarantees-aicloud-lps-10q"] == expected["nvidia-guarantees-total-10q"]


# ---- phase 4 data files
PHASE4 = ["deal-realisation", "export-policy-events", "policy-drivers", "lab-quality", "lab-prices", "ai-vendor-share", "compute-per-task", "construction-delays"]
load = lambda f: load_manual_series(read(f"data/manual/{f}.csv"))


@pytest.mark.parametrize("f", PHASE4)
def test_phase4_file_parses_sourced_no_look_ahead(f):
    series = load(f)
    assert series
    for s in series:
        for p in s["points"]:
            assert p["source"]["url"].startswith("https://") and p["asKnownAt"] >= p["date"]


def test_export_policy_events_on_the_ladder():
    s = next(x for x in load("export-policy-events") if x["id"] == "export-regime-history")
    dates = [p["date"] for p in s["points"]]
    assert len(dates) >= 6 and dates == sorted(dates) and all(p["value"] in [0, 0.25, 0.5, 0.75, 1] for p in s["points"])


def test_realisation_cases():
    pts = [p for s in load("deal-realisation") if s["id"].startswith("realisation-") for p in s["points"]]
    assert len(pts) >= 6
    titles = "\n".join(p["source"].get("title", "") for p in pts)
    assert re.search("NVIDIA.OpenAI letter", titles) and re.search("Ohio", titles)
    loi = next(p for p in pts if re.search("NVIDIA.OpenAI letter", p["source"].get("title", "")))
    assert abs(loi["value"] - 0.3) < 1e-6 and loi["asKnownAt"] >= "2026-02-01"
    assert all(p["value"] >= 0 for s in load("deal-realisation") for p in s["points"])

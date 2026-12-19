# Step P Task 7: the data pipeline's loaders (ports of tests/series, manual-financials, coverage, entities, deals,
# data/sites and check-build-fresh tests). Data-content checks stay in Vitest, reading the built JSON.
import pytest

from aidm.data.csvjs import parse_csv
from aidm.data.fresh import normalize_build_file, stale_build_files
from aidm.data.loaders import (build_fx_table, build_series, coverage_report, fred_to_series, load_deals, load_entities,
                               load_manual_financials, load_sites)
from conftest import ROOT

HEADER = "series_id,name,unit,provider,kind,date,value,as_known_at,source_url,source_title,retrieved,status"


def row(**over):
    return {"series_id": "cds5y-oracle-ice", "name": "Oracle 5y CDS (ICE)", "unit": "bp", "provider": "ICE", "kind": "condition",
            "date": "2025-11-14", "value": "106", "as_known_at": "2025-11-14", "source_url": "https://example.com/a",
            "source_title": "Example", "retrieved": "2026-11-25", "status": "secondary", **over}


# ---- CSV
def test_csv_quotes_escapes_crlf_blank_lines():
    assert parse_csv('a,b,c\r\n1,"x, y","say ""hi"""\r\n\r\n2,,z\n') == [{"a": "1", "b": "x, y", "c": 'say "hi"'}, {"a": "2", "b": "", "c": "z"}]
    with pytest.raises(ValueError, match="field"):
        parse_csv("a,b\n1,2,3\n")
    with pytest.raises(ValueError, match="quote"):
        parse_csv('a,b\n1,"oops\n')


# ---- series
def test_series_grouped_sorted_with_sources():
    series = build_series([row(date="2026-03-27", value="198.18", as_known_at="2026-03-30", source_url="https://example.com/b"), row(),
                           row(series_id="cds5y-oracle-spgmi", name="Oracle 5y CDS (S&P Global MI)", provider="S&P Global MI",
                               date="2026-11-25", value="356", as_known_at="2026-11-25")])
    assert [s["id"] for s in series] == ["cds5y-oracle-ice", "cds5y-oracle-spgmi"]
    ice = series[0]
    assert (ice["provider"], ice["unit"], ice["kind"]) == ("ICE", "bp", "condition")
    assert [[p["date"], p["value"], p["asKnownAt"]] for p in ice["points"]] == [["2025-11-14", 106, "2025-11-14"], ["2026-03-27", 198.18, "2026-03-30"]]
    assert ice["points"][1]["source"] == {"url": "https://example.com/b", "title": "Example", "retrieved": "2026-11-25", "status": "secondary"}
    assert ice["source"]["url"] == "https://example.com/b"  # the latest point's source


@pytest.mark.parametrize("rows,match", [
    ([row(series_id="cds5y-oracle", provider="ICE"), row(series_id="cds5y-oracle", provider="S&P Global MI")], "provider"),
    ([row(), row(unit="%", date="2026-01-01", as_known_at="2026-01-01")], "unit"),
    ([row(value="~106")], "value"), ([row(value="")], "value"), ([row(status="Primary")], "status"),
    ([row(date="Oct 2025")], "date"), ([row(provider="")], "provider"), ([row(), row()], "duplicate"),
    ([row(date="2025-12-09", as_known_at="2025-12-08")], "as_known_at"),
])
def test_series_rejects_bad_rows(rows, match):
    with pytest.raises(ValueError, match=match):
        build_series(rows)


def test_series_point_known_later_is_kept():
    assert build_series([row(date="2025-12-09", as_known_at="2026-10-24")])[0]["points"][0]["asKnownAt"] == "2026-10-24"


def test_fred_csv():
    meta = {"name": "10-year Treasury yield", "unit": "%", "kind": "condition", "lagDays": 1, "retrieved": "2026-11-26"}
    s = fred_to_series("DGS10", "observation_date,DGS10\n2026-11-20,4.1\n2026-11-21,.\n", meta)
    assert s["points"] == [{"date": "2026-11-20", "value": 4.1, "asKnownAt": "2026-11-21"}]
    assert fred_to_series("RAMPAIALL", "observation_date,RAMPAIALL\n2026-10-01,56.8\n", {**meta, "lagDays": 45})["points"][0]["asKnownAt"] == "2026-11-15"
    assert (s["id"], s["provider"], s["source"]["url"]) == ("DGS10", "FRED", "https://fred.stlouisfed.org/series/DGS10")
    with pytest.raises(ValueError, match="DGS10"):
        fred_to_series("DGS10", "observation_date,SOFR\n2026-11-20,4.1\n", meta)


# ---- manual financials
FIN_HEADER = "entity_id,metric,segment,period_start,period_end,value,currency,as_known_at,source_url,source_title,retrieved,status"
TAIL = "2026-10-16,https://www.sec.gov/x,TSMC 6-K,2026-11-26,primary-filing"
csv = lambda *lines: "\n".join([FIN_HEADER, *lines]) + "\n"
FX = {"TWD": [{"date": "2026-07-15", "value": 32}], "KRW": [], "EUR": []}
ENTITIES = load_entities(ROOT / "config" / "entities.json")


def test_financials_convert_and_keep_original():
    [f] = load_manual_financials(csv(f"tsmc,revenue,,2026-07-01,2026-09-30,3200000000000,TWD,{TAIL}"), ENTITIES, FX)
    assert (f["value"], f["originalCurrency"], f["originalValue"], f["fxRate"]) == (100_000_000_000, "TWD", 3_200_000_000_000, 32)
    assert (f["quarter"], f["weeks"], f["derived"], f["asKnownAt"]) == ("2026Q3", 13, False, "2026-10-16")
    assert f["source"] == {"url": "https://www.sec.gov/x", "title": "TSMC 6-K", "retrieved": "2026-11-26", "status": "primary-filing"}


def test_financials_rates():
    fx2 = {"TWD": [{"date": "2026-06-30", "value": 99}, {"date": "2026-07-01", "value": 30}, {"date": "2026-09-30", "value": 34},
                   {"date": "2026-10-01", "value": 99}], "KRW": [], "EUR": []}
    assert load_manual_financials(csv(f"tsmc,revenue,,2026-07-01,2026-09-30,3200000000000,TWD,{TAIL}"), ENTITIES, fx2)[0]["fxRate"] == 32
    fx3 = {"TWD": [], "KRW": [], "EUR": [{"date": "2026-09-29", "value": 0.8}, {"date": "2026-10-01", "value": 9}]}
    [f] = load_manual_financials(csv("asml,cash,,2026-09-30,2026-09-30,8000000000,EUR,2026-10-15,https://www.sec.gov/y,ASML 6-K,2026-11-26,primary-filing"), ENTITIES, fx3)
    assert (f["value"], f["fxRate"], f["weeks"], f["quarter"]) == (10_000_000_000, 0.8, 0, "2026Q3")


def test_financials_usd_with_segment():
    [f] = load_manual_financials(csv('nvidia,segmentRevenue,"Data Center - AI Clouds, Industrial & Enterprise",2026-07-27,2026-10-25,'
                                     "47474000000,USD,2026-11-17,https://example.com/p,NVIDIA,2026-11-25,primary-company"), ENTITIES, FX)
    assert (f["value"], f["segment"], f["quarter"], f["weeks"]) == (47_474_000_000, "Data Center - AI Clouds, Industrial & Enterprise", "2026Q3", 13)
    assert "originalCurrency" not in f and "fxRate" not in f


@pytest.mark.parametrize("line,match", [
    (f"tsmc,revenue,,2026-07-01,2026-09-30,1,,{TAIL}", "currency"),
    (f"not-an-entity,revenue,,2026-07-01,2026-09-30,1,USD,{TAIL}", "entity"),
    (f"sk-hynix,revenue,,2026-07-01,2026-09-30,1,KRW,{TAIL}", "FX|rate"),
    (f"tsmc,revenue,,2026-07-01,2026-09-30,,TWD,{TAIL}", "value"),
    (f"tsmc,ebitda,,2026-07-01,2026-09-30,1,TWD,{TAIL}", "metric"),
    (f"tsmc,revenue,,2026-07-01,2026-07-31,1,TWD,{TAIL}", "quarter|period"),
    ("tsmc,revenue,,2026-07-01,2026-09-30,3200000000000,TWD,2026-09-29,https://www.sec.gov/x,TSMC 6-K,2026-11-26,primary-filing", "look-ahead"),
])
def test_financials_reject(line, match):
    with pytest.raises(ValueError, match=match):
        load_manual_financials(csv(line), ENTITIES, FX)


def test_financials_known_on_last_day():
    line = "tsmc,revenue,,2026-07-01,2026-09-30,3200000000000,TWD,2026-09-30,https://www.sec.gov/x,TSMC 6-K,2026-11-26,primary-filing"
    assert load_manual_financials(csv(line), ENTITIES, FX)[0]["asKnownAt"] == "2026-09-30"


def test_fx_table_foreign_per_usd():
    fred = lambda i, pts: {"id": i, "points": [{"date": d, "value": v, "asKnownAt": d} for d, v in pts]}
    t = build_fx_table(fred("DEXTAUS", [("2026-11-20", 31.5)]), fred("DEXKOUS", [("2026-11-20", 1400)]), fred("DEXUSEU", [("2026-11-20", 1.25)]))
    assert t == {"TWD": [{"date": "2026-11-20", "value": 31.5}], "KRW": [{"date": "2026-11-20", "value": 1400}], "EUR": [{"date": "2026-11-20", "value": 0.8}]}


# ---- coverage
ACME = {"id": "acme", "name": "Acme", "layer": "chips", "kind": "public-company", "xbrl": True, "currency": "USD"}
OTHER = {**ACME, "id": "other", "name": "Other", "layer": "cloud"}


def fact(eid, metric, q, status="primary-filing", known="2026-01-01"):
    return {"entityId": eid, "metric": metric, "quarter": q, "periodStart": "2025-01-01", "periodEnd": "2025-03-31", "weeks": 13,
            "value": 5, "derived": False, "asKnownAt": known, "source": {"url": "https://x", "retrieved": "2026-01-01", "status": status}}


def test_coverage():
    r = coverage_report([ACME], [fact("acme", "revenue", "2025Q1"), fact("acme", "revenue", "2025Q3")], "2024Q1", "2025Q4")
    assert next(x for x in r if x["metric"] == "revenue") == {"entityId": "acme", "metric": "revenue", "firstQuarter": "2025Q1",
                                                              "lastQuarter": "2025Q3", "gaps": ["2025Q2"], "unverifiedCount": 0}
    r = coverage_report([ACME], [fact("acme", "capex", "2025Q2"), fact("acme", "capex", "2025Q2", known="2026-02-01"), fact("acme", "capex", "2025Q3")], "2022Q1", "2025Q4")
    assert next(x for x in r if x["metric"] == "capex")["gaps"] == []
    r = coverage_report([ACME], [fact("acme", "revenue", "2025Q1", "unverified"), fact("acme", "revenue", "2020Q1", "unverified"),
                                 fact("acme", "revenue", "2025Q2")], "2022Q1", "2025Q4")
    rev = next(x for x in r if x["metric"] == "revenue")
    assert (rev["firstQuarter"], rev["unverifiedCount"]) == ("2025Q1", 1)
    r = coverage_report([ACME, OTHER], [fact("acme", "revenue", "2025Q1")], "2024Q1", "2025Q4")
    ni = next(x for x in r if x["entityId"] == "acme" and x["metric"] == "netIncome")
    assert ni == {"entityId": "acme", "metric": "netIncome", "gaps": [], "unverifiedCount": 0}
    assert "firstQuarter" not in next(x for x in r if x["entityId"] == "other" and x["metric"] == "revenue")


# ---- entities, deals, sites
def test_entities_load_and_reject_duplicates():
    assert len({e["id"] for e in ENTITIES}) == len(ENTITIES)
    with pytest.raises(ValueError, match="duplicate"):
        load_entities(ROOT / "tests" / "fixtures" / "entities-duplicate.json")


def test_deals_loader_errors():
    fx = ROOT / "tests" / "fixtures"
    with pytest.raises(ValueError, match="unknown entity.*not-a-company"):
        load_deals(fx / "deal-unknown-party.json", ENTITIES)
    with pytest.raises(ValueError, match="fixture-unknown-vehicle.*unknown entity.*no-such-spv"):
        load_deals(fx / "deal-unknown-vehicle.json", ENTITIES)
    with pytest.raises(ValueError, match="duplicate deal id.*fixture-dup"):
        load_deals(fx / "deal-duplicate-id.json", ENTITIES)
    with pytest.raises(ValueError, match="fixture-bad-schema"):
        load_deals(fx / "deal-bad-schema.json", ENTITIES)
    with pytest.raises(ValueError, match="unknown entity.*openai"):
        load_deals(fx / "deal-duplicate-id.json", [e for e in ENTITIES if e["id"] != "openai"])
    assert len(load_deals(ROOT / "data" / "deals" / "deals.json", ENTITIES)) >= 35


SITES_HEADER = "site_id,owner,region,mw,connection,expected_energised,energised_mw,as_known_at,source_url,source_title,retrieved,status"
SITES = SITES_HEADER + "\n" + "abilene-1,oracle,ERCOT,1200,firm,2026-06-30,200,2025-03-01,https://x.example,t,2026-12-01,secondary\n" \
    + "abilene-1,oracle,ERCOT,1200,firm,2026-06-30,900,2026-09-01,https://x.example,t,2026-12-01,secondary"


def test_sites_versions_and_rejections():
    rows = load_sites(SITES, {"oracle"}, {"ERCOT"})
    assert len(rows) == 2 and rows[1] == {"siteId": "abilene-1", "owner": "oracle", "region": "ERCOT", "mw": 1200, "connection": "firm",
                                          "expectedEnergised": "2026-06-30", "energisedMw": 900, "asKnownAt": "2026-09-01",
                                          "sourceUrl": "https://x.example", "sourceTitle": "t", "retrieved": "2026-12-01", "status": "secondary"}
    with pytest.raises(ValueError, match="energised_mw"):
        load_sites(SITES.replace(",900,", ",1300,"), {"oracle"}, {"ERCOT"})
    with pytest.raises(ValueError, match="region"):
        load_sites(SITES, {"oracle"}, {"PJM"})
    with pytest.raises(ValueError, match="owner"):
        load_sites(SITES, {"nobody"}, {"ERCOT"})
    with pytest.raises(ValueError, match="date"):
        load_sites(SITES.replace("2026-06-30", "2026-6-30"), {"oracle"}, {"ERCOT"})
    assert "expectedEnergised" not in load_sites(SITES.replace(",2026-06-30,200,", ",,200,"), {"oracle"}, {"ERCOT"})[0]


# ---- freshness check
manifest = lambda built, facts=10: f'{{"builtAt":"{built}","counts":{{"facts":{facts}}}}}'


def test_fresh_rules():
    assert stale_build_files({"manifest.json": manifest("2026-11-26T10:00:00Z"), "a.json": "[1,2]\n"},
                             {"manifest.json": manifest("2026-11-27T09:00:00Z"), "a.json": "[1, 2]"}) == []
    assert stale_build_files({"manifest.json": manifest("t1", 10), "a.json": "[1,2]"},
                             {"manifest.json": manifest("t2", 11), "a.json": "[1,3]"}) == ["a.json", "manifest.json"]
    assert stale_build_files({"a.json": "1"}, {"b.json": "1"}) == ["a.json", "b.json"]
    assert normalize_build_file("other.json", '{"builtAt":"x"}') == {"builtAt": "x"}
    assert normalize_build_file("manifest.json", '{"builtAt":"x","n":1}') == {"n": 1}


def test_site_state_column_is_optional_and_checked():
    import pytest as _pt
    from aidm.data.loaders import load_sites
    base = SITES_HEADER + ",state\n" + "abilene-1,oracle,ERCOT,1200,firm,2026-06-30,200,2025-03-01,https://x.example,t,2026-12-01,secondary,"
    assert "state" not in load_sites(base + "\n", {"oracle"}, {"ERCOT"})[0]
    assert load_sites(base + "TX\n", {"oracle"}, {"ERCOT"})[0]["state"] == "TX"
    with _pt.raises(ValueError, match="state must be"):
        load_sites(base + "Texas\n", {"oracle"}, {"ERCOT"})

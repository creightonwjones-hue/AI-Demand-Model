# Step P Task 7: SEC XBRL extraction (port of tests/xbrl.test.ts).
import copy
import json

import pytest

from aidm.data import schema
from aidm.data.loaders import load_entities
from aidm.data.xbrl import extract_quarterly, load_metric_map, value_as_of
from conftest import ROOT

MAP = load_metric_map(ROOT / "config" / "sec-metrics.json")
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "xbrl-mini.json").read_text())
ENTITY = {"id": "mini-co", "name": "Mini Co", "layer": "chips", "kind": "public-company", "ticker": "MINI", "cik": "0001234567", "xbrl": True, "currency": "USD"}
ENTITIES = {e["id"]: e for e in load_entities(ROOT / "config" / "entities.json")}
FACTS = extract_quarterly(FIXTURE, ENTITY, MAP)
rev = lambda q: [f for f in FACTS if f["metric"] == "revenue" and f["quarter"] == q]
sub = lambda d, **kw: all(d.get(k) == v for k, v in kw.items())


def test_decumulates_year_to_date():
    assert sub(rev("2026Q2")[0], value=150, derived=True, asKnownAt="2026-07-30", periodStart="2026-04-01", periodEnd="2026-06-30", weeks=13)
    assert sub(rev("2026Q3")[0], value=170, derived=True)
    assert sub(rev("2026Q4")[0], value=180, derived=True, asKnownAt="2027-02-15")
    assert len(rev("2026Q2")) == 1


def test_restatements_and_as_of():
    assert sorted(f["value"] for f in rev("2026Q1")) == [100, 110] and not any(f["derived"] for f in rev("2026Q1"))
    assert value_as_of(FACTS, "mini-co", "revenue", "2026Q1", "2026-12-31")["value"] == 100
    assert value_as_of(FACTS, "mini-co", "revenue", "2026Q1", "2027-03-01")["value"] == 110
    assert value_as_of(FACTS, "mini-co", "revenue", "2026Q1", "2026-04-29") is None
    assert value_as_of(FACTS, "mini-co", "revenue", "2026Q4", "2027-02-14") is None


def test_stock_metrics_and_filters():
    assert sub(next(f for f in FACTS if f["metric"] == "cash" and f["quarter"] == "2026Q2"), value=60, weeks=0)
    assert sub(next(f for f in FACTS if f["metric"] == "cash" and f["quarter"] == "2026Q1"), value=50, periodStart="2026-03-31", periodEnd="2026-03-31", derived=False)
    assert not any(f.get("form") == "8-K" for f in FACTS) and not any(f["value"] == 999 for f in FACTS)
    assert not any(f["metric"] == "netIncome" for f in FACTS)
    assert [[f["quarter"], f["value"]] for f in FACTS if f["metric"] == "epsDiluted"] == [["2026Q1", 0.5]]


def test_sources_and_tags():
    for f in FACTS:
        schema.fact(f)
        assert f["tag"][0].isupper()
    s = rev("2026Q4")[0]
    assert s["source"]["url"] == "https://www.sec.gov/Archives/edgar/data/1234567/000123456727000005/"
    assert (s["source"]["retrieved"], s["source"]["status"], s["form"]) == ("2027-02-15", "primary-filing", "10-K")


def test_tag_priority_per_filing():
    capex = [f for f in FACTS if f["metric"] == "capex" and f["quarter"] == "2026Q1"]
    assert [[f["asKnownAt"], f["value"]] for f in capex] == [["2026-04-30", 30], ["2027-02-15", 31]]


def _row(val, filed, accn):
    return {"end": "2026-03-31", "val": val, "accn": accn, "fy": 2026, "fp": "Q1", "form": "10-Q", "filed": filed}


def test_zero_does_not_beat_nonzero_fallback():
    doc = {"facts": {"us-gaap": {
        "LongTermDebt": {"units": {"USD": [_row(0, "2026-04-30", "0001234567-26-000001"), _row(0, "2026-07-30", "0001234567-26-000002")]}},
        "LongTermNotesAndLoans": {"units": {"USD": [_row(70, "2026-04-30", "0001234567-26-000001")]}}}}}
    debt = [f for f in extract_quarterly(doc, ENTITY, MAP) if f["metric"] == "longTermDebt"]
    assert next(f for f in debt if f["asKnownAt"] == "2026-04-30")["value"] == 70
    assert next(f for f in debt if f["asKnownAt"] == "2026-07-30")["value"] == 0


def test_instants_align_with_flow_quarters():
    inst = lambda end, val: {"end": end, "val": val, "accn": "0001234567-26-000099", "fy": 2027, "fp": "Q2", "form": "10-Q", "filed": "2026-09-01"}
    doc = {"facts": {"us-gaap": {
        "Revenues": {"units": {"USD": [{"start": "2026-04-27", "end": "2026-07-26", "val": 500, "accn": "0001234567-26-000099", "form": "10-Q", "filed": "2026-09-01"}]}},
        "CashAndCashEquivalentsAtCarryingValue": {"units": {"USD": [inst("2026-07-26", 1), inst("2026-08-31", 2), inst("2026-01-25", 3), inst("2026-03-31", 4)]}}}}}
    facts = extract_quarterly(doc, ENTITY, MAP)
    cash_q = lambda end: next(f["quarter"] for f in facts if f["metric"] == "cash" and f["periodEnd"] == end)
    assert next(f for f in facts if f["metric"] == "revenue")["quarter"] == "2026Q2"
    assert [cash_q(e) for e in ["2026-07-26", "2026-08-31", "2026-01-25", "2026-03-31"]] == ["2026Q2", "2026Q3", "2025Q4", "2026Q1"]


def test_shares_and_rpo():
    f = lambda start, end, val, filed, accn="0001234567-26-000010": {**({"start": start} if start else {}), "end": end, "val": val, "accn": accn, "form": "10-Q", "filed": filed}
    doc = {"facts": {"us-gaap": {
        "WeightedAverageNumberOfDilutedSharesOutstanding": {"units": {"shares": [
            f("2026-01-01", "2026-03-31", 1000, "2026-04-30", "0001234567-26-000001"), f("2026-01-01", "2026-06-30", 1010, "2026-07-30"),
            f("2026-04-01", "2026-06-30", 1020, "2026-07-30"), f("2026-01-01", "2026-09-30", 1030, "2026-10-30", "0001234567-26-000020"),
            f("2026-07-01", "2026-09-30", 1030, "2026-10-30", "0001234567-26-000020")]}},
        "RevenueRemainingPerformanceObligation": {"units": {"USD": [f(None, "2026-06-30", 5e9, "2026-07-30")]}}}}}
    facts = extract_quarterly(doc, ENTITY, MAP)
    sh = [x for x in facts if x["metric"] == "dilutedShares"]
    assert [[x["quarter"], x["value"], x["derived"]] for x in sh] == [["2026Q1", 1000, False], ["2026Q2", 1020, False], ["2026Q3", 1030, False]]
    assert sh[0]["tag"] == "WeightedAverageNumberOfDilutedSharesOutstanding"
    assert sub(next(x for x in facts if x["metric"] == "remainingPerformanceObligations"), quarter="2026Q2", value=5e9, weeks=0, periodStart="2026-06-30", asKnownAt="2026-07-30")
    assert all(x["value"] not in (1000, 1020) for x in facts if x["metric"] != "dilutedShares")


def _mistag_doc(q_val=400):
    k10, q10 = "0001234567-26-000040", "0001234567-26-000030"
    dur = lambda s, e, v, a, form, filed: {"start": s, "end": e, "val": v, "accn": a, "form": form, "filed": filed}
    return {"facts": {"us-gaap": {
        "Revenues": {"units": {"USD": [dur("2026-03-01", "2026-05-31", q_val, k10, "10-K", "2026-06-20")]}},
        "RevenueFromContractWithCustomerExcludingAssessedTax": {"units": {"USD": [
            dur("2025-06-01", "2026-02-28", 290, q10, "10-Q", "2026-03-10"), dur("2025-06-01", "2026-05-31", 400, k10, "10-K", "2026-06-20")]}}}}}


def test_mistagged_three_month_total_dropped_genuine_kept():
    fs = [f for f in extract_quarterly(_mistag_doc(), ENTITY, MAP) if f["metric"] == "revenue" and f["quarter"] == "2026Q2"]
    assert len(fs) == 1 and sub(fs[0], value=110, derived=True, asKnownAt="2026-06-20", tag="RevenueFromContractWithCustomerExcludingAssessedTax")
    ok = [f for f in extract_quarterly(_mistag_doc(111), ENTITY, MAP) if f["metric"] == "revenue" and f["quarter"] == "2026Q2"]
    assert [[f["value"], f["derived"], f["tag"]] for f in ok] == [[111, False, "Revenues"]]


def test_noncurrent_debt_preferred():
    inst = lambda tag, val: {tag: {"units": {"USD": [_row(val, "2026-04-30", "0001234567-26-000001")]}}}
    doc = {"facts": {"us-gaap": {**inst("LongTermDebt", 120), **inst("LongTermDebtNoncurrent", 100)}}}
    assert [[f["value"], f["tag"]] for f in extract_quarterly(doc, ENTITY, MAP) if f["metric"] == "longTermDebt"] == [[100, "LongTermDebtNoncurrent"]]


@pytest.mark.parametrize("ticker,eid", [("GOOGL", "alphabet"), ("NVDA", "nvidia"), ("ORCL", "oracle")])
def test_real_filings(ticker, eid):
    facts = extract_quarterly(json.loads((ROOT / "data" / "raw" / "sec" / f"{ticker}_companyfacts.json").read_text()), ENTITIES[eid], MAP)
    if eid == "alphabet":  # the original 10-Q vintage filed under a fallback tag
        assert value_as_of(facts, "alphabet", "revenue", "2020Q1", "2020-12-31")["value"] == 41_159_000_000
    if eid == "nvidia":
        assert value_as_of(facts, "nvidia", "revenue", "2026Q2", "2026-11-26")["value"] == 96_221_000_000
        assert sub(value_as_of(facts, "nvidia", "revenue", "2025Q4", "2026-11-26"), value=215_938_000_000 - 147_811_000_000, derived=True, asKnownAt="2026-02-25")
    if eid == "oracle":  # the derived FY22 Q4, not the annual total mis-tagged as a 3-month fact
        v = value_as_of(facts, "oracle", "revenue", "2022Q2", "2022-12-31")
        assert abs(v["value"] - 11.84e9) < 5e6 and sub(v, asKnownAt="2022-06-21", derived=True)

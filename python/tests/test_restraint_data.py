# Restraint Task 1: the data the hyperscaler restraint decision needs (design 2026-12-19 §7).
import json

from conftest import ROOT

FIN = json.loads((ROOT / "data" / "build" / "financials.json").read_text())
SERIES = {s["id"]: s for s in json.loads((ROOT / "data" / "build" / "series.json").read_text())}
FIRMS = ["microsoft", "alphabet", "amazon", "meta"]
CLOUD_FIRMS = ["microsoft", "alphabet", "amazon"]


def _quarters(entity: str, metric: str, segment: str | None = None) -> set[str]:
    return {f["quarter"] for f in FIN if f["entityId"] == entity and f["metric"] == metric
            and (segment is None or f.get("segment") == segment)}


def test_sec_has_depreciation_and_operating_income():
    for firm in FIRMS:
        assert len(_quarters(firm, "depreciation")) >= 8, firm
        assert len(_quarters(firm, "operatingIncome")) >= 8, firm


def test_cloud_segment_rows_exist():
    for firm in CLOUD_FIRMS:
        assert len(_quarters(firm, "segmentRevenue", "AI demand proxy")) >= 8, firm


def _covers(sid: str, first: str, last: str) -> bool:
    dates = [p["date"] for p in SERIES[sid]["points"]]
    return min(dates) <= first and max(dates) >= last


def test_bust_series_cover_their_busts():
    busts = [s for s in SERIES.values() if s["kind"] == "bust"]
    telecom = [s for s in busts if "communication" in s["name"].lower()]
    shale = [s for s in busts if "mining" in s["name"].lower() or "oil" in s["name"].lower()]
    assert telecom and shale
    assert any(_covers(s["id"], "1995-01-01", "2005-10-01") for s in telecom)
    assert all(_covers(s["id"], "2010-01-01", "2018-10-01") for s in shale)


NEW_MANUAL = ["transformer-lead-weeks-niac", "transformer-lead-weeks-woodmac-power", "transformer-lead-weeks-woodmac-gsu",
              "dc-opposition-usd-dcw", "consensus-capex-growth-cy2026", "consensus-capex-growth-cy2027",
              "consensus-capex-growth-cy2028"]


def test_manual_restraint_series_sourced():
    for sid in NEW_MANUAL:
        s = SERIES[sid]
        assert s["source"]["url"].startswith("http") and s["source"]["status"], sid
        assert all(p["asKnownAt"] for p in s["points"]), sid
    dcw = {p["date"][:7]: p["value"] for p in SERIES["dc-opposition-usd-dcw"]["points"]}
    assert dcw["2025-06"] == 98e9
    assert dcw["2026-03"] == 130e9


# ---- fetch helpers (FRED's table page for series whose CSV download is refused; cloud segments from XBRL instances)
def test_fred_table_page_converts_to_fredgraph_csv():
    from aidm.data.fetch import fred_table_to_csv
    html = ("<table><tr><th>DATE</th><th>VALUE</th></tr><tr><td>1958-01-01</td><td>2.499</td></tr>"
            "<tr><td>1958-04-01</td><td>.</td></tr><tr><td>1958-07-01</td><td>2.259</td></tr></table>")
    assert fred_table_to_csv("X1", html) == "observation_date,X1\n1958-01-01,2.499\n1958-04-01,\n1958-07-01,2.259\n"


INSTANCE = """<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi"
 xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:amzn="http://amazon.com/20260930">
 <context id="q"><entity><identifier>x</identifier><segment>
  <xbrldi:explicitMember dimension="us-gaap:StatementBusinessSegmentsAxis">amzn:AmazonWebServicesSegmentMember</xbrldi:explicitMember>
 </segment></entity><period><startDate>2026-07-01</startDate><endDate>2026-09-30</endDate></period></context>
 <context id="na"><entity><identifier>x</identifier><segment>
  <xbrldi:explicitMember dimension="us-gaap:StatementBusinessSegmentsAxis">amzn:NorthAmericaSegmentMember</xbrldi:explicitMember>
 </segment></entity><period><startDate>2026-07-01</startDate><endDate>2026-09-30</endDate></period></context>
 <context id="two"><entity><identifier>x</identifier><segment>
  <xbrldi:explicitMember dimension="us-gaap:StatementBusinessSegmentsAxis">amzn:AmazonWebServicesSegmentMember</xbrldi:explicitMember>
  <xbrldi:explicitMember dimension="srt:ProductOrServiceAxis">amzn:OtherMember</xbrldi:explicitMember>
 </segment></entity><period><startDate>2026-07-01</startDate><endDate>2026-09-30</endDate></period></context>
 <us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax contextRef="q" unitRef="usd">45984000000</us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax>
 <us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax contextRef="na" unitRef="usd">112852000000</us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax>
 <us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax contextRef="two" unitRef="usd">1000000</us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax>
 <us-gaap:OperatingIncomeLoss contextRef="q" unitRef="usd">17000000000</us-gaap:OperatingIncomeLoss>
</xbrl>"""


def test_segment_revenue_read_from_an_instance():
    from aidm.data.segments import instance_segment_raw
    raw = instance_segment_raw(INSTANCE, ["AmazonWebServicesSegmentMember"], "0001018724-26-000040", "10-Q", "2026-10-30")
    assert raw == [{"start": "2026-07-01", "end": "2026-09-30", "val": 45984000000, "accn": "0001018724-26-000040",
                    "form": "10-Q", "filed": "2026-10-30", "member": "AmazonWebServicesSegmentMember"}]


def test_segment_member_renamed_or_resegmented_is_kept_apart():
    from aidm.data.segments import segment_facts
    entity = {"id": "microsoft", "cik": "0000789019", "name": "Microsoft"}
    raw = [{"start": "2026-04-01", "end": "2026-06-30", "val": 30e9, "accn": "a1", "form": "10-K", "filed": "2026-07-30",
            "member": "IntelligentCloudMember"},
           {"start": "2026-07-01", "end": "2026-09-30", "val": 40e9, "accn": "a2", "form": "10-Q", "filed": "2026-10-28",
            "member": "AgentsAndInfraMember"}]
    tags = {f["quarter"]: f["tag"] for f in segment_facts(raw, entity)}
    assert tags == {"2026Q2": "RevenueFromContractWithCustomerExcludingAssessedTax|IntelligentCloudMember",
                    "2026Q3": "RevenueFromContractWithCustomerExcludingAssessedTax|AgentsAndInfraMember"}


def test_segment_facts_are_labelled_as_the_ai_demand_proxy():
    from aidm.data.segments import segment_facts
    entity = {"id": "amazon", "cik": "0001018724", "name": "Amazon"}
    raw = [{"start": "2026-07-01", "end": "2026-09-30", "val": 45984000000, "accn": "0001018724-26-000040", "form": "10-Q",
            "filed": "2026-10-30"}]
    [f] = segment_facts(raw, entity)
    assert (f["metric"], f["segment"], f["quarter"], f["value"]) == ("segmentRevenue", "AI demand proxy", "2026Q3", 45984000000)


def test_segment_facts_use_only_each_filings_own_current_period():
    # A 10-K's prior-year columns are recast to the new segment definition; mixing them with an older 10-Q's nine months
    # gives a nonsense fourth quarter (Microsoft FY2023 Q4 came out at $9.0B from its FY2025 10-K).
    from aidm.data.segments import segment_facts
    entity = {"id": "microsoft", "cik": "0000789019", "name": "Microsoft"}
    m = "IntelligentCloudMember"
    raw = [{"start": "2022-07-01", "end": "2023-03-31", "val": 63e9, "accn": "q3", "form": "10-Q", "filed": "2023-04-25", "member": m},
           {"start": "2022-07-01", "end": "2023-06-30", "val": 87e9, "accn": "k23", "form": "10-K", "filed": "2023-07-27", "member": m},
           {"start": "2022-07-01", "end": "2023-06-30", "val": 72e9, "accn": "k25", "form": "10-K", "filed": "2025-07-30", "member": m},
           {"start": "2024-07-01", "end": "2025-06-30", "val": 106e9, "accn": "k25", "form": "10-K", "filed": "2025-07-30", "member": m}]
    q2 = [f["value"] for f in segment_facts(raw, entity) if f["quarter"] == "2023Q2"]
    assert q2 == [24e9]


def test_equity_raises_file():
    # Cloud equity-raise design 2026-12-20: real raises by the borrowing-funded clouds (SEC 424B5) and their prices.
    import csv
    rows = list(csv.DictReader((ROOT / "data" / "manual" / "equity-raises.csv").open()))
    assert len(rows) >= 6
    for r in rows:
        assert r["entity_id"] in {"oracle", "coreweave", "nebius"}
        assert float(r["usd"]) > 0 and float(r["shares_outstanding"]) > 0
        assert r["as_known_at"] == r["date"] and r["source_url"].startswith("https://www.sec.gov/")
    oracle = {r["date"] for r in rows if r["entity_id"] == "oracle"}
    assert {"2026-02-02", "2026-11-02"} <= oracle
    assert "2026-06-23" not in oracle  # that filing only added sales agents to the February program (ledger ruling)
    assert not any(r["entity_id"] == "nebius" and r["date"] == "2025-07-03" for r in rows)
    for firm in {"oracle", "coreweave", "nebius"}:
        closes = [c["date"] for c in json.loads((ROOT / "data" / "raw" / "prices" / f"{firm}.json").read_text())["closes"]]
        for r in rows:
            if r["entity_id"] == firm:
                assert closes[0] < r["date"] < closes[-1]

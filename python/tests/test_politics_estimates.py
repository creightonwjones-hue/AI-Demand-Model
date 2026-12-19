"""Politics Task 2 (design 2026-12-19 §5.3, §8): state shares per power region and the local block/delay base rate."""
import json

import pytest

from aidm.estimates import politics
from conftest import ROOT

BUILD = ROOT / "data" / "build"
SERIES = json.loads((BUILD / "series.json").read_text())
POL = json.loads((BUILD / "politics.json").read_text())
FACTS = json.loads((BUILD / "financials.json").read_text())
REGIONS = [r["id"] for r in json.loads((ROOT / "config" / "power-regions.json").read_text())["regions"]]
CONFIG = json.loads((ROOT / "config" / "region-states.json").read_text())


def _est(as_of):
    return politics.estimate(POL, SERIES, FACTS, CONFIG, as_of, pipeline_years=3, delay_quarters=4)


def test_state_shares_sum_to_one_per_region():
    e = _est("2026-10-31")
    assert set(e["stateShares"]) == set(REGIONS)
    for region, shares in e["stateShares"].items():
        assert all(st in POL["states"] for st in shares), region
        assert shares == {} or sum(shares.values()) == pytest.approx(1), region
    assert e["stateShares"]["ERCOT"] == {"TX": 1}
    assert set(e["stateShares"]["PJM"]) == {"VA", "PA", "OH", "IL"}
    assert e["stateShares"]["PJM"]["VA"] > 0.6  # Virginia dominates PJM data-centre load
    assert set(e["stateShares"]["us-other"]) == set(POL["states"])  # national shares
    assert e["stateShares"]["rest-of-world"] == {}


def test_every_model_state_is_in_some_region():
    members = {st for sts in CONFIG["regions"].values() for st in sts}
    assert set(POL["states"]) <= members
    assert set(CONFIG["regions"]) <= set(REGIONS)


def test_local_risk_before_dcw_data_is_zero_with_reason():
    r = _est("2023-03-31")["localRisk"]
    assert r["blockPerQuarter"] == 0 and r["delayPerQuarter"] == 0 and r["n"] == 0
    assert "no Data Center Watch data yet" in r["method"]
    assert r["delayQuarters"] == 4


def test_local_risk_known_case():
    # $10B blocked or delayed in the quarter; four-firm capex $250B a quarter ($1,000B a year); a one-year pipeline
    # holds $1,000B of planned projects, so 1% of it is hit per quarter, split 50/50 as DCW gives no block/delay split.
    r = politics.local_risk([("2026-03-31", 10e9)], 1000e9, pipeline_years=1, delay_quarters=2)
    assert r["blockPerQuarter"] + r["delayPerQuarter"] == pytest.approx(0.01)
    assert r["blockPerQuarter"] == pytest.approx(0.005) and r["n"] == 1 and r["delayQuarters"] == 2
    assert "50/50" in r["method"]


def test_local_risk_uses_only_known_quarters():
    late = _est("2026-10-31")["localRisk"]
    assert late["n"] == 2  # 2026Q1 and Q2; 2025Q2 is outside the last four quarters
    assert 0 < late["blockPerQuarter"] < 0.1
    mid = _est("2025-09-30")["localRisk"]
    assert mid["n"] == 1  # only 2025Q2 is known

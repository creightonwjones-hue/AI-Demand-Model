"""Politics Task 1 (design 2026-12-19 §8): election results, data-centre positions, enacted policies and bills, and the
numeric series the state players read, each row sourced."""
import json

from aidm.data.politics import load_politics
from aidm.data.schema import STATUSES
from conftest import ROOT

TEXT = (ROOT / "data" / "manual" / "politics.csv").read_text()


def _rows():
    return load_politics(TEXT)


def test_politics_rows_are_sourced():
    rows = _rows()
    assert rows
    for r in rows:
        assert r["sourceUrl"].startswith("http") and r["sourceTitle"]
        assert r["status"] in STATUSES and r["retrieved"] and r["asKnownAt"]
        assert r["kind"] in ("control", "position", "policy", "bill")
        assert r["jurisdiction"] == "us" or (len(r["jurisdiction"]) == 2 and r["jurisdiction"].isupper())


def test_2026_results_recorded():
    rows = _rows()
    gov = lambda st: [r for r in rows if r["jurisdiction"] == st and r["kind"] == "control" and r["detail"].startswith("governor")]
    for st in ["TX", "OH", "GA", "WI"]:
        new = [r for r in gov(st) if r["date"] >= "2027-01-01"]
        assert new and new[0]["value"] == "D" and new[0]["asKnownAt"] <= "2026-12-19", st
    for chamber in ["upper", "lower"]:
        c = [r for r in rows if r["jurisdiction"] == "us" and r["kind"] == "control" and r["detail"].startswith(chamber)]
        assert any(r["date"] == "2027-01-03" and r["value"] == "D" for r in c), chamber
    pres = [r for r in rows if r["jurisdiction"] == "us" and r["kind"] == "control" and r["detail"].startswith("president")]
    assert max(pres, key=lambda r: r["date"])["value"] == "R"
    # a governor-elect's restrict pledge is recorded as a position in [-1, 1]
    for st in ["TX", "OH", "GA", "WI"]:
        pos = [r for r in rows if r["jurisdiction"] == st and r["kind"] == "position"]
        assert pos and all(-1 <= float(r["value"]) <= 1 for r in pos) and float(pos[-1]["value"]) > 0, st


def test_control_values_and_dates_are_valid():
    for r in _rows():
        if r["kind"] == "control":
            assert r["value"] in ("D", "R", "split")
            assert r["detail"].split()[0] in ("governor", "upper", "lower", "president")


def test_every_model_state_has_load_share_and_price():
    built = json.loads((ROOT / "data" / "build" / "politics.json").read_text())
    series = {s["id"] for s in json.loads((ROOT / "data" / "build" / "series.json").read_text())}
    assert len(built["states"]) >= 10
    for st in built["states"]:
        assert f"dc-load-share-{st.lower()}" in series and f"elec-price-{st.lower()}" in series, st
    assert "elec-price-us" in series and "dc-poll-oppose-us" in series


def test_named_sites_have_state_or_unknown():
    sites = json.loads((ROOT / "data" / "build" / "sites.json").read_text())
    for s in sites:
        st = s.get("state")
        assert st is None or (len(st) == 2 and st.isupper())
    assert any(s.get("state") == "OH" for s in sites)  # SB Energy's Ports site

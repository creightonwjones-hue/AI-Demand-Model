"""Restraint Task 7 (design 2026-12-19 §6): a simulated bust path is checked against the shape of past busts."""
from aidm.calibrate.busts import bust_check

RANGES = {"peakToTrough": [0.233, 0.662], "slowdownToPeak": [0, 11]}


def test_bust_check_accepts_a_path_inside_the_ranges():
    # grows to a peak at quarter 6 (growth peaks two quarters earlier), then falls 40%
    path = [100, 110, 125, 145, 160, 170, 175, 160, 140, 120, 110, 105, 105, 106, 108, 110]
    out = bust_check(path, RANGES)
    assert out["ok"] is True
    assert abs(out["peakToTrough"] - (1 - 105 / 175)) < 1e-12
    assert 0 <= out["slowdownToPeak"] <= 11


def test_bust_check_rejects_a_path_that_never_falls():
    out = bust_check([100 + 5 * i for i in range(16)], RANGES)
    assert out["ok"] is False
    assert out["peakToTrough"] == 0


def test_bust_path_holds_the_warning_signs_for_a_bust_episode_then_lets_them_follow_the_model(engine):
    # restraint Task 10 ruling: signs at bust level for BUST_EPISODE_QUARTERS, then free — so a bust can bottom out
    from aidm.calibrate.busts import BUST_EPISODE_QUARTERS
    from aidm.calibrate.search import load_params
    assert BUST_EPISODE_QUARTERS == 4
    keys = engine.request("pipeline_keys", origins=[])
    p = {k: v["value"] for k, v in load_params().items()}
    held = engine.bust_path(keys["latest"], keys["baselineStart"], {**p, "caughtOutWeight": 0.5}, episode_quarters=16)["capex"]
    episode = engine.bust_path(keys["latest"], keys["baselineStart"], {**p, "caughtOutWeight": 0.5})["capex"]
    assert episode[:BUST_EPISODE_QUARTERS] == held[:BUST_EPISODE_QUARTERS]
    assert episode[-1] > held[-1]


def test_bust_path_uses_the_theories_given_not_the_shipped_file(engine):
    # restraint Task 10: the bust check must judge the configuration being calibrated, so reruns repeat
    import json
    from aidm.calibrate.run import ROOT
    from aidm.calibrate.search import load_params
    keys = engine.request("pipeline_keys", origins=[])
    p = {k: v["value"] for k, v in load_params().items()}
    base = json.loads((ROOT / "config" / "theories.json").read_text())
    on = {"decisionsMode": "games", "theories": {k: {**v, "enabled": True} for k, v in base["theories"].items()}}
    off = {**on, "theories": {**on["theories"], "caughtOut": {**on["theories"]["caughtOut"], "enabled": False}}}
    a = engine.bust_path(keys["latest"], keys["baselineStart"], p, theories=on)["capex"]
    b = engine.bust_path(keys["latest"], keys["baselineStart"], p, theories=off)["capex"]
    assert a != b


def test_a_crash_followed_by_a_new_record_still_counts_as_a_crash():
    path = [106, 85, 68, 54, 54, 54, 57, 61, 63, 68, 75, 85, 89, 97, 103, 109]
    out = bust_check(path, RANGES)
    assert abs(out["peakToTrough"] - (1 - 54 / 106)) < 1e-12

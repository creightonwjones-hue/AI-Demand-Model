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

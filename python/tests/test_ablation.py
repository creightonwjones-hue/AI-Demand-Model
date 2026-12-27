"""Restraint Task 9 (design 2026-12-19 §6): recency weights, per-firm shrinkage, the bust constraint, a frozen
calibration start and the reversed ablation rule for the caution theories."""
import json
import math

import aidm.calibrate.search as search
from aidm.backtest.scoring import weighted_objective
from aidm.calibrate.ablation import CAUTION_THEORIES, keep_theory
from aidm.calibrate.run import DECISION_KEYS
from aidm.calibrate.search import calibrate_decisions, load_params, shrink_penalty, start_params
from conftest import ROOT


def _row(origin: str, err: float, target: str = "nvidiaRevenue") -> dict:
    return {"target": target, "origin": origin, "quarter": origin, "model": 100 * (1 + err), "actual": 100.0}


def test_weighted_objective_halves_weight_every_4_quarters_back():
    rows = [_row("2025Q2", 0.10), _row("2024Q2", 0.30)]
    assert math.isclose(weighted_objective(rows), (10 * 1 + 30 * 0.5) / 1.5, rel_tol=1e-12)
    rows = [_row("2025Q2", 0.10), _row("2023Q2", 0.30)]
    assert math.isclose(weighted_objective(rows), (10 * 1 + 30 * 0.25) / 1.25, rel_tol=1e-12)
    # each scored target is weighted on its own, then the targets are averaged
    two = [_row("2025Q2", 0.10), _row("2025Q2", 0.20, "hyperscalerCapex")]
    assert math.isclose(weighted_objective(two), 15, rel_tol=1e-12)
    assert math.isnan(weighted_objective([]))


def test_shrink_penalty_is_0_at_scale_1_and_symmetric_in_log():
    p = load_params()
    firms = ["Microsoft", "Alphabet", "Amazon", "Meta"]
    # the other firms stay at 1 whatever the calibrated values are
    at = lambda **v: {**p, **{f"cautionScale{k}": {**p[f"cautionScale{k}"], "value": v.get(k, 1.0)} for k in firms}}
    assert shrink_penalty(at(**{f: 1.0 for f in firms})) == 0
    assert math.isclose(shrink_penalty(at(Microsoft=2.0)), shrink_penalty(at(Microsoft=0.5)), rel_tol=1e-12)
    assert math.isclose(shrink_penalty(at(Microsoft=2.0)), p["shrinkWeight"]["value"] * math.log(2) ** 2, rel_tol=1e-12)


def test_caution_theories_are_always_kept():
    # Owner decision 2026-12-20 replaces the reversed rule (off if dropping gains 0.5): caution stays on.
    assert CAUTION_THEORIES == {"realOptions", "caughtOut"}
    assert keep_theory("realOptions", 10.0, 9.6)
    assert keep_theory("realOptions", 10.0, 9.4)
    assert keep_theory("caughtOut", 10.0, 12.0)
    assert not keep_theory("tobinsQ", 10.0, 10.4)       # the usual rule: kept only if dropping it costs 0.5
    assert keep_theory("tobinsQ", 10.0, 10.6)


def test_all_on_calibration_starts_from_the_reference_values():
    ref = json.loads((ROOT / "config" / "engine-params-reference.json").read_text())
    assert all(k in ref for k in DECISION_KEYS)
    p = load_params()
    moved = {**p, "behindPenalty": {**p["behindPenalty"], "value": p["behindPenalty"]["value"] * 3}}
    a, b = start_params(p, ref, DECISION_KEYS), start_params(moved, ref, DECISION_KEYS)
    assert {k: a[k]["value"] for k in DECISION_KEYS} == {k: b[k]["value"] for k in DECISION_KEYS} == {k: ref[k]["value"] for k in DECISION_KEYS}
    assert a["gpuAccountingLifeQuarters"] == p["gpuAccountingLifeQuarters"]  # only the decision settings are reset


def test_restraint_settings_are_calibrated_but_the_waiting_floor_and_cap_are_not():
    for k in ["caughtOutWeight", "cautionScaleMicrosoft", "cautionScaleAlphabet", "cautionScaleAmazon", "cautionScaleMeta"]:
        assert k in DECISION_KEYS
    assert "realOptionsDeltaFloor" not in DECISION_KEYS and "realOptionsPremiumCap" not in DECISION_KEYS


def test_a_candidate_failing_the_bust_check_is_rejected(monkeypatch):
    p = load_params()
    # stub engine: fit error falls as behindPenalty rises, so without the check the search would take the largest value
    def fake_score(engine, params, origins, theories):
        v = params["behindPenalty"]["value"]
        return [{"target": "nvidiaRevenue", "origin": "2025Q2", "quarter": "2025Q2", "model": 100 + 10 / (1 + v), "actual": 100.0}]
    monkeypatch.setattr(search, "score", fake_score)
    v0 = p["behindPenalty"]["value"]
    free = calibrate_decisions(None, p, ["behindPenalty"], {}, 3, 1, ["2025Q2"])
    assert free["best"]["behindPenalty"]["value"] > v0
    checked = []
    accept = lambda q: checked.append(q["behindPenalty"]["value"]) or q["behindPenalty"]["value"] <= v0
    res = calibrate_decisions(None, p, ["behindPenalty"], {}, 3, 1, ["2025Q2"], accept=accept)
    assert res["best"]["behindPenalty"]["value"] == v0
    assert res["rejected"] >= 1 and len(checked) == 4  # one bust check for the start and one per candidate


def test_a_start_failing_the_bust_check_is_not_kept(monkeypatch):
    p = load_params()
    def fake_score(engine, params, origins, theories):  # fit error rises with behindPenalty: the start is the best fit
        v = params["behindPenalty"]["value"]
        return [{"target": "nvidiaRevenue", "origin": "2025Q2", "quarter": "2025Q2", "model": 100 + v, "actual": 100.0}]
    monkeypatch.setattr(search, "score", fake_score)
    v0 = p["behindPenalty"]["value"]
    res = calibrate_decisions(None, p, ["behindPenalty"], {}, 3, 1, ["2025Q2"], accept=lambda q: q["behindPenalty"]["value"] != v0)
    assert res["best"]["behindPenalty"]["value"] != v0
    assert res["startRejected"] is True


def test_politics_theories_are_kept_and_reported_not_testable():
    from aidm.calibrate.ablation import POLITICS_THEORIES, keep_theory, history_note
    assert POLITICS_THEORIES == {"voterPressure", "interestGroups", "stateCompetition", "policyDiffusion", "vetoPlayers"}
    for name in POLITICS_THEORIES:
        assert keep_theory(name, 10.0, 5.0)  # even when switching it off would help validation
        assert history_note(name) == "not testable on history"
    assert history_note("peckingOrder") is None


def test_abc_reports_the_politics_weights():
    from aidm.calibrate.abc_run import abc_keys
    from aidm.calibrate.run import DECISION_KEYS
    keys = abc_keys()
    assert set(DECISION_KEYS) <= set(keys)
    assert {"politicsPartyLean", "politicsVoterWeight", "lambdaPolitics"} <= set(keys)
    assert "politicsPartyLean" not in DECISION_KEYS  # not calibrated against the backtest


def test_the_bust_check_applies_only_when_a_caution_theory_is_on():
    # restraint Task 10 ruling: without realOptions or caughtOut nothing can make capex fall, so no setting could pass
    from aidm.calibrate.ablation import bust_check_applies
    on = lambda **kw: {"theories": {k: {"enabled": v} for k, v in kw.items()}}
    assert bust_check_applies(on(peckingOrder=True, caughtOut=True, realOptions=False)) is True
    assert bust_check_applies(on(peckingOrder=True, caughtOut=False, realOptions=True)) is True
    assert bust_check_applies(on(peckingOrder=True, caughtOut=False, realOptions=False)) is False


def test_trying_candidates_side_by_side_gives_the_same_answer(monkeypatch):
    from aidm.calibrate import search
    p = load_params()
    keys = ["behindPenalty", "qWeight", "caughtOutWeight"]
    monkeypatch.setattr(search, "score", lambda _e, _q, _o, _t: [])
    fit = lambda _rows, q: abs(q["behindPenalty"]["value"] - 0.8) + abs(q["qWeight"]["value"] - 0.03) + abs(q["caughtOutWeight"]["value"] - 1)
    ok = lambda q: q["caughtOutWeight"]["value"] < 0.9
    alone = calibrate_decisions(None, p, keys, {}, 5, 3, ["2025Q2"], fit_fn=fit, accept=ok)
    pooled = calibrate_decisions(None, p, keys, {}, 5, 3, ["2025Q2"], fit_fn=fit, accept=ok, pool=[(None, ok)] * 4)
    assert pooled["fitMape"] < fit([], p)
    assert {k: pooled[k] for k in ("fitMape", "tried", "rejected")} == {k: alone[k] for k in ("fitMape", "tried", "rejected")}
    assert [pooled["best"][k]["value"] for k in keys] == [alone["best"][k]["value"] for k in keys]


def test_a_refit_is_a_proposal_until_applied(monkeypatch, tmp_path):
    import json
    import pytest
    from aidm.calibrate import run
    cand = json.loads(run.CANDIDATE.read_text())
    p = load_params()
    for k, (old, _new) in cand["changed"].items():
        p[k] = {**p[k], "value": old}
    (tmp_path / "config").mkdir()
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "load_params", lambda: json.loads(json.dumps(p)))
    out = run.apply_refit()
    assert all(out[k]["value"] == new for k, (_old, new) in cand["changed"].items())
    first = next(iter(cand["changed"]))
    p[first]["value"] += 1  # the live setting has moved on since the refit
    with pytest.raises(ValueError, match="run the refit again"):
        run.apply_refit()

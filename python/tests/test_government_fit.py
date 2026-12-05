# Step P upgrade 3: export-policy fit by Newton's method with Laplace standard errors.
import json
import math
import pathlib

import numpy as np

from aidm.estimates.government import WEIGHT_ORDER, fit, log_posterior

FIX = pathlib.Path(__file__).parent / "fixtures"
GOV = json.loads((FIX / "government.json").read_text())


def _arrays(inp):
    keys = inp["keys"]
    X = np.array(inp["X"], dtype=float).reshape(len(inp["X"]), 3, len(keys))
    return keys, X, np.array(inp["actual"], dtype=int), np.array(inp["active"], dtype=bool)


def _w(out, keys):
    return np.array([out["weights"][k] for k in keys])


def test_fit_is_at_the_optimum():
    """No small move of any fitted weight raises the log posterior."""
    for g in GOV["fits"]:
        keys, X, y, act = _arrays(g["inputs"])
        out = fit(g["inputs"], GOV["priorSd"])
        w = _w(out, keys)
        best = log_posterior(w, X, y, act, GOV["priorSd"])
        for j in np.where(act)[0]:
            for h in (1e-4, -1e-4):
                v = w.copy()
                v[j] += h
                assert log_posterior(v, X, y, act, GOV["priorSd"]) <= best + 1e-12


def test_sd_matches_finite_difference_curvature():
    g = next(x for x in GOV["fits"] if x["combo"] == "111")
    keys, X, y, act = _arrays(g["inputs"])
    out = fit(g["inputs"], GOV["priorSd"])
    w, a, h = _w(out, keys), np.where(act)[0], 1e-4
    H = np.zeros((len(a), len(a)))
    f = lambda v: log_posterior(v, X, y, act, GOV["priorSd"])
    for i, ji in enumerate(a):
        for k, jk in enumerate(a):
            e1, e2 = np.eye(len(w))[ji] * h, np.eye(len(w))[jk] * h
            H[i, k] = (f(w + e1 + e2) - f(w + e1 - e2) - f(w - e1 + e2) + f(w - e1 - e2)) / (4 * h * h)
    sd = np.sqrt(np.diag(np.linalg.inv(-H)))
    for i, j in enumerate(a):
        assert math.isclose(out["sd"][keys[j]], sd[i], rel_tol=1e-4), keys[j]


def test_no_history_gives_the_prior():
    inp = {"keys": ["statusQuo", "momentum"], "X": [], "actual": [], "active": [True, True], "dir": []}
    out = fit(inp, 0.7)
    assert out["weights"]["statusQuo"] == 1 and out["weights"]["momentum"] == 1
    assert math.isclose(out["sd"]["statusQuo"], 0.7) and math.isclose(out["sd"]["momentum"], 0.7)
    assert out["moves"] == 0


def test_switched_off_weights_are_zero_with_no_error():
    g = next(x for x in GOV["fits"] if x["combo"] == "001")
    out = fit(g["inputs"], GOV["priorSd"])
    for k in WEIGHT_ORDER:
        if k not in ("statusQuo", "momentum"):
            assert out["weights"][k] == 0 and out["sd"][k] == 0, k
    cov = np.array(out["cov"])
    assert cov.shape == (7, 7) and np.allclose(cov, cov.T)
    i, j = WEIGHT_ORDER.index("statusQuo"), WEIGHT_ORDER.index("momentum")
    assert math.isclose(math.sqrt(cov[i, i]), out["sd"]["statusQuo"])
    assert cov[0, 0] == 0 and cov[i, j] != 0


def test_sd_is_close_to_sampling():
    """Laplace standard errors against random-walk Metropolis on the same posterior (within 15%)."""
    g = next(x for x in GOV["fits"] if x["combo"] == "001")
    keys, X, y, act = _arrays(g["inputs"])
    out = fit(g["inputs"], GOV["priorSd"])
    a = np.where(act)[0]
    cov = np.array(out["cov"])[np.ix_([WEIGHT_ORDER.index(keys[j]) for j in a], [WEIGHT_ORDER.index(keys[j]) for j in a])]
    L = np.linalg.cholesky(cov)
    rng = np.random.default_rng(1)
    cur = _w(out, keys)
    lp, draws = log_posterior(cur, X, y, act, GOV["priorSd"]), []
    for s in range(40000):
        prop = cur.copy()
        prop[a] += 0.8 * L @ rng.standard_normal(len(a))
        lq = log_posterior(prop, X, y, act, GOV["priorSd"])
        if math.log(rng.random()) < lq - lp:
            cur, lp = prop, lq
        if s >= 4000 and s % 4 == 0:
            draws.append(cur[a].copy())
    sampled = np.array(draws).std(axis=0)
    for i, j in enumerate(a):
        assert abs(out["sd"][keys[j]] / sampled[i] - 1) < 0.15, keys[j]

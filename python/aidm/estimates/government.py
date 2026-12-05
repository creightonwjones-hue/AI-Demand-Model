"""The export-policy fit: weights of a logit over tighten / hold / loosen with a normal prior centred on equal weights
(1) of sd govPriorSd — the same model as the port of fitGovernment (src/engine/players/government.ts).

Step P upgrade 3 (plan 2026-12-05-step-p-upgrade3-export-fit.md): the optimum is found by Newton's method on the exact
log posterior (concave, so the optimum is unique) instead of 2,000 fixed gradient steps, and each weight gets a standard
error from the curvature there (Laplace approximation; `sd`, and `cov` for drawing correlated weights). Inputs come
from the engine (governmentFitInputs)."""
from __future__ import annotations

import math

import numpy as np

DIRS = [1, 0, -1]  # tighten, hold, loosen
WEIGHT_ORDER = ["security", "economy", "capture", "election", "statusQuo", "momentum", "coalition"]
MAX_ITER = 100
STEP_TOL = 1e-8  # converged when the Newton step (distance to the optimum) is below this in every weight
FLAT_TOL = 1e-6  # ... or when no improvement is measurable in floating point and the step is below this


def log_posterior(w: np.ndarray, X: np.ndarray, actual: np.ndarray, active: np.ndarray, prior_sd: float) -> float:
    """Log likelihood of the actual choices plus the normal prior on the active weights (up to a constant)."""
    prior = -float(((w - 1)[active] ** 2).sum()) / (2 * prior_sd * prior_sd)
    if len(actual) == 0:
        return prior
    u = X @ w
    top = u.max(axis=1)
    lse = top + np.log(np.exp(u - top[:, None]).sum(axis=1))
    return float((u[np.arange(len(actual)), actual] - lse).sum()) + prior


def _grad_hess(w, X, actual, prior_sd):
    k = len(w)
    g = -(w - 1) / (prior_sd * prior_sd)
    H = -np.eye(k) / (prior_sd * prior_sd)
    if len(actual):
        u = X @ w
        e = np.exp(u - u.max(axis=1, keepdims=True))
        p = e / e.sum(axis=1, keepdims=True)
        mu = np.einsum("io,iok->ik", p, X)
        g = g + (X[np.arange(len(actual)), actual, :] - mu).sum(axis=0)
        H = H - np.einsum("io,iok,iol->kl", p, X, X) + mu.T @ mu
    return g, H


def fit(inputs: dict, prior_sd: float) -> dict:
    keys, active = inputs["keys"], np.array(inputs["active"], dtype=bool)
    X = np.array(inputs["X"], dtype=float).reshape(len(inputs["X"]), len(DIRS), len(keys))  # [row][option][key]
    actual = np.array(inputs["actual"], dtype=int)
    n = len(actual)
    a = np.where(active)[0]
    w = active.astype(float)  # start at equal weights (1) for the theories on, 0 otherwise
    cov_a = np.zeros((0, 0))
    if len(a):
        for _ in range(MAX_ITER):
            g, H = _grad_hess(w, X, actual, prior_sd)
            step = np.linalg.solve(H[np.ix_(a, a)], -g[a])
            if np.abs(step).max() < STEP_TOL:
                break
            f0, t = log_posterior(w, X, actual, active, prior_sd), 1.0
            while t > 1e-6:  # backtracking: never accept a step that lowers the posterior
                v = w.copy()
                v[a] += t * step
                if log_posterior(v, X, actual, active, prior_sd) >= f0:
                    break
                t /= 2
            else:
                if np.abs(step).max() < FLAT_TOL:
                    break  # at the optimum to floating-point precision
                raise RuntimeError("export-policy fit: no Newton step improves the posterior")
            w = v
        else:
            raise RuntimeError(f"export-policy fit did not converge in {MAX_ITER} Newton steps")
        _, H = _grad_hess(w, X, actual, prior_sd)
        cov_a = np.linalg.inv(-H[np.ix_(a, a)])
    weights = {k: 0.0 for k in WEIGHT_ORDER}
    weights.update({k: float(v) for k, v in zip(keys, w)})
    cov = np.zeros((len(WEIGHT_ORDER), len(WEIGHT_ORDER)))
    idx = [WEIGHT_ORDER.index(keys[j]) for j in a]
    cov[np.ix_(idx, idx)] = cov_a
    sd = {k: float(math.sqrt(cov[i, i])) for i, k in enumerate(WEIGHT_ORDER)}
    log_lik, hits, direction, moves = 0.0, 0, 0, 0
    for i in range(n):
        u = [float(sum(weights[k] * X[i, o, j] for j, k in enumerate(keys))) for o in range(len(DIRS))]
        top = max(u)
        ex = [math.exp(x - top) for x in u]
        log_lik += math.log(ex[actual[i]] / sum(ex))
        d = inputs["dir"][i]
        if d != 0:
            moves += 1
            if u[actual[i]] > u[DIRS.index(-d)]:
                direction += 1
            if u.index(max(u)) == actual[i]:
                hits += 1
    return {"weights": weights, "sd": sd, "cov": [[float(x) for x in r] for r in cov], "logLik": log_lik,
            "hitRate": hits / moves if moves else 0, "directionRate": direction / moves if moves else 0, "moves": moves}

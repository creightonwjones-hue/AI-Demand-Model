"""The export-policy fit (port of fitGovernment in src/engine/players/government.ts): maximum-likelihood weights of a
logit over tighten / hold / loosen, with a normal prior centred on equal weights (1) of sd govPriorSd, fitted by 2000
steps of gradient ascent at rate 0.05. Inputs come from the engine (governmentFitInputs)."""
from __future__ import annotations

import math

import numpy as np

FIT_STEPS = 2000
FIT_RATE = 0.05
DIRS = [1, 0, -1]  # tighten, hold, loosen
WEIGHT_ORDER = ["security", "economy", "capture", "election", "statusQuo", "momentum", "coalition"]


def fit(inputs: dict, prior_sd: float) -> dict:
    keys, active = inputs["keys"], np.array(inputs["active"], dtype=bool)
    X = np.array(inputs["X"], dtype=float).reshape(len(inputs["X"]), len(DIRS), len(keys))  # [row][option][key]
    actual = np.array(inputs["actual"], dtype=int)
    n = len(actual)
    w = active.astype(float)  # start at equal weights (1) for the theories on, 0 otherwise
    rows = np.arange(n)
    for _ in range(FIT_STEPS):
        grad = np.where(active, -(w - 1) / (prior_sd * prior_sd), 0.0)
        if n:
            u = X @ w
            e = np.exp(u - u.max(axis=1, keepdims=True))
            p = e / e.sum(axis=1, keepdims=True)
            expected = np.einsum("io,iok->ik", p, X)
            grad = grad + np.where(active, (X[rows, actual, :] - expected).sum(axis=0), 0.0)
        w = np.where(active, w + FIT_RATE * grad / max(1, n), w)
    weights = {k: 0.0 for k in WEIGHT_ORDER}
    weights.update({k: float(v) for k, v in zip(keys, w)})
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
    return {"weights": weights, "logLik": log_lik, "hitRate": hits / moves if moves else 0,
            "directionRate": direction / moves if moves else 0, "moves": moves}

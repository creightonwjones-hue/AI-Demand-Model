"""Approximate Bayesian computation over the decision settings (Step P upgrade 5; plan
2026-12-06-step-p-upgrade5-abc.md).

ABC-SMC (population Monte Carlo; Beaumont et al. 2009, Toni et al. 2009) on the log scale: generation 0 samples the
prior; each later generation lowers the tolerance to the median distance of the previous one, proposes by perturbing a
weighted draw of the previous particles with a Gaussian of twice their weighted covariance, keeps proposals within the
tolerance, and reweights them by prior / proposal mixture. Each generation draws from its own random stream (seed,
generation), so the result does not depend on how proposals are batched for evaluation.
"""
from __future__ import annotations

import math
from collections.abc import Callable, Sequence

import numpy as np

PRIOR_FACTOR = 4.0  # prior: log-uniform from value / 4 to value × 4, inside the setting's min/max
QUANTILE = 0.5  # next tolerance = this quantile of the current particles' distances
MIN_ACCEPT = 0.03  # stop when fewer proposals than this are accepted in a generation

Distance = Callable[[list[dict[str, float]]], Sequence[float | tuple[float, dict]]]


def make_prior(params: dict, keys: list[str]) -> dict[str, dict[str, float]]:
    """Independent log-uniform priors, ¼× to 4× the current value, clipped to [min, max]."""
    out = {}
    for k in keys:
        v = params[k]["value"]
        if not v > 0:
            raise ValueError(f"{k}: a log-uniform prior needs a positive value, got {v}")
        lo = max(params[k].get("min", -math.inf), v / PRIOR_FACTOR)
        hi = min(params[k].get("max", math.inf), v * PRIOR_FACTOR)
        if not 0 < lo < hi:
            raise ValueError(f"{k}: empty prior range [{lo}, {hi}]")
        out[k] = {"lo": float(lo), "hi": float(hi)}
    return out


def _split(r) -> tuple[float, dict]:
    d, info = (float(r[0]), r[1]) if isinstance(r, tuple) else (float(r), {})
    return (d if math.isfinite(d) else math.inf), info  # a failed score (NaN) is never accepted


def abc_smc(distance: Distance, prior: dict, n: int = 200, generations: int = 6, max_runs: int = 8000,
            seed: int = 0, batch: int = 32) -> dict:
    """Run ABC-SMC; `distance` scores a batch of settings (dicts) and may return (distance, info) pairs."""
    keys = list(prior)
    zlo = np.array([math.log(prior[k]["lo"]) for k in keys])
    zhi = np.array([math.log(prior[k]["hi"]) for k in keys])
    to_values = lambda z: {k: float(math.exp(x)) for k, x in zip(keys, z)}
    runs = 0
    gens: list[dict] = []
    pop: dict | None = None  # z (n×d), weights (n), distances (n), info (n)
    stopped = "generations"
    for g in range(generations):
        rng = np.random.default_rng([seed, g])
        if pop is None:
            eps, cov, chol = math.inf, None, None
        else:
            eps = float(np.quantile(pop["d"], QUANTILE))
            w = pop["w"]
            mean = w @ pop["z"]
            cov = 2 * ((pop["z"] - mean).T * w) @ (pop["z"] - mean) + 1e-12 * np.eye(len(keys))
            chol = np.linalg.cholesky(cov)
        acc_z, acc_d, acc_i = [], [], []
        proposed = 0
        while len(acc_z) < n:
            if runs >= max_runs:
                stopped = "run budget"
                break
            cands = []
            while len(cands) < batch:
                if pop is None:
                    z = zlo + (zhi - zlo) * rng.random(len(keys))
                else:
                    j = rng.choice(len(pop["w"]), p=pop["w"])
                    z = pop["z"][j] + chol @ rng.standard_normal(len(keys))
                    if (z < zlo).any() or (z > zhi).any():
                        continue  # outside the prior: zero density, never run
                cands.append(z)
            results = distance([to_values(z) for z in cands])
            runs += len(cands)
            for z, r in zip(cands, results):
                if len(acc_z) >= n:
                    break  # evaluated beyond the n-th acceptance: discarded (keeps the answer batch-independent)
                proposed += 1
                d, info = _split(r)
                if d <= eps:
                    acc_z.append(z)
                    acc_d.append(d)
                    acc_i.append(info)
        if len(acc_z) < n:
            break
        Z = np.array(acc_z)
        if pop is None:
            w = np.full(n, 1 / n)
        else:
            diff = Z[:, None, :] - pop["z"][None, :, :]
            sol = np.linalg.solve(chol, diff.reshape(-1, len(keys)).T).T.reshape(diff.shape)
            kern = np.exp(-0.5 * (sol ** 2).sum(axis=2))  # common normalising constant cancels
            w = 1 / (kern @ pop["w"])
            w = w / w.sum()
        pop = {"z": Z, "w": w, "d": np.array(acc_d), "info": acc_i}
        gens.append({"generation": g, "epsilon": eps if math.isfinite(eps) else None, "proposed": proposed,
                     "accepted": n, "acceptance": n / proposed})
        if pop is not None and g > 0 and n / proposed < MIN_ACCEPT:
            stopped = "low acceptance"
            break
    if pop is None:
        raise RuntimeError("ABC: the run budget ended before the first generation was complete")
    particles = [{"values": to_values(z), "weight": float(w), "distance": float(d), **({"info": i} if i else {})}
                 for z, w, d, i in zip(pop["z"], pop["w"], pop["d"], pop["info"])]
    return {"particles": particles, "generations": gens, "runs": runs, "stopped": stopped}


def _wq(x: np.ndarray, w: np.ndarray, q: float) -> float:
    o = np.argsort(x)
    c = np.cumsum(w[o]) - 0.5 * w[o]
    return float(np.interp(q, c / w.sum(), x[o]))


def summarise(out: dict, prior: dict) -> dict:
    """Per setting: weighted 5th/50th/95th percentiles, the prior's, and `shrink` = posterior 90% width over prior 90%
    width on the log scale (1 = the data says nothing; near 0 = pinned down)."""
    w = np.array([p["weight"] for p in out["particles"]])
    res = {}
    for k, pr in prior.items():
        x = np.array([p["values"][k] for p in out["particles"]])
        q05, q50, q95 = (_wq(x, w, q) for q in (0.05, 0.5, 0.95))
        lr = math.log(pr["hi"] / pr["lo"])
        p05, p95 = pr["lo"] * math.exp(0.05 * lr), pr["lo"] * math.exp(0.95 * lr)
        res[k] = {"p05": q05, "median": q50, "p95": q95, "priorP05": p05, "priorP95": p95,
                  "shrink": math.log(q95 / q05) / math.log(p95 / p05)}
    return res

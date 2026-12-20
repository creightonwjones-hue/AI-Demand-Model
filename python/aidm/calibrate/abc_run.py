"""`aidm abc`: ABC-SMC over the decision settings on the shipped configuration (Step P upgrade 5), writing
config/engine-param-posterior.json. One path settings (config/engine-params.json) and the gate are not changed."""
from __future__ import annotations

import datetime as dt
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ..backtest.report import rolling_report
from ..backtest.scoring import ALL_ORIGINS, decision_fit_rows, holdout_rows, objective, validation_rows
from ..engine import Engine
from ..jsonio import write_json
from .abc import abc_smc, make_prior, summarise
from .run import DECISION_KEYS
from .search import load_params, restraint_fit, theories_on

ROOT = Path(__file__).resolve().parents[3]
POSTERIOR = ROOT / "config" / "engine-param-posterior.json"
SEED = 20261206


def _rows(engine: Engine, params: dict, values: dict, origins: list[str], theories: dict) -> list[dict]:
    over = {**{k: v["value"] for k, v in params.items()}, **values}
    return rolling_report(engine.backtest_paths(origins, theories, over))["rows"]


def _scores(rows: list[dict], params: dict | None = None) -> dict:
    out = {"fit": objective(decision_fit_rows(rows)), "validation": objective(validation_rows(rows)),
           "holdout": objective(holdout_rows(rows))}
    if params is not None:  # restraint design §6: the distance is the recency-weighted fit plus per-firm shrinkage
        out["distance"] = restraint_fit(rows, params)
    return out


# Politics design 2026-12-19 §6: the politics weights are not calibrated against the backtest, but the ABC run takes them
# within their assumption ranges; on history (before any poll) they are inert and reported so.
POLITICS_KEYS = ["politicsPartyLean", "politicsVoterWeight", "politicsJobsWeight", "politicsCompetitionWeight",
                 "politicsDiffusionWeight", "politicsStatusQuoWeight", "lambdaPolitics"]


def abc_keys() -> list[str]:
    return [*DECISION_KEYS, *POLITICS_KEYS]


def run_abc(engines: list[Engine], n: int = 200, generations: int = 6, max_runs: int = 8000,
            origins: list[str] | None = None, keys: list[str] | None = None, path: Path = POSTERIOR) -> dict:
    origins = origins or ALL_ORIGINS
    keys = keys or abc_keys()
    params = load_params()
    theories = json.loads((ROOT / "config" / "theories.json").read_text())
    prior = make_prior(params, keys)
    pool = ThreadPoolExecutor(len(engines))

    def batch(values: list[dict]) -> list[list[dict]]:
        """Settings spread over the engines (candidate i on engine i mod E), results in input order."""
        lanes = [list(range(i, len(values), len(engines))) for i in range(len(engines))]
        out: list = [None] * len(values)

        def lane(e: Engine, idx: list[int]) -> None:
            for i in idx:
                out[i] = _rows(e, params, values[i], origins, theories)
        list(pool.map(lane, engines, lanes))
        return out

    t0 = time.time()
    base = batch([{}])[0]
    point = _scores(base)
    model = lambda rows: [r["model"] for r in rows]
    # Inert screen: a setting whose prior ends both reproduce the current rows is not used by the shipped theories.
    ends = batch([{k: prior[k][side]} for k in keys for side in ("lo", "hi")])
    inert = [k for i, k in enumerate(keys) if model(ends[2 * i]) == model(base) and model(ends[2 * i + 1]) == model(base)]
    sampled = [k for k in keys if k not in inert]
    print(f"abc: point fit {point['fit']:.2f}%; {len(inert)} of {len(keys)} settings unused by the shipped theories: {', '.join(inert)}")

    def distance(values: list[dict]) -> list[tuple[float, dict]]:
        res = [_scores(r, {**params, **{k: {**params[k], "value": x} for k, x in v.items()}}) for r, v in zip(batch(values), values)]
        return [(s["distance"], s) for s in res]

    res = abc_smc(distance, {k: prior[k] for k in sampled}, n=n, generations=generations, max_runs=max_runs, seed=SEED)
    pool.shutdown()
    summary = summarise(res, {k: prior[k] for k in sampled})
    for k in inert:
        lo, hi = prior[k]["lo"], prior[k]["hi"]
        summary[k] = {"inert": True, "priorP05": lo * (hi / lo) ** 0.05, "priorP95": lo * (hi / lo) ** 0.95}
    w = [p["weight"] for p in res["particles"]]
    post = {s: sum(wi * p["info"][s] for wi, p in zip(w, res["particles"])) for s in ("fit", "validation", "holdout")}
    out = {
        "computed": dt.date.today().isoformat(),
        "method": "ABC-SMC (Beaumont et al. 2009): log-uniform priors ¼×–4× the One path value; distance = games-mode "
                  "backtest MAPE on target quarters to 2025Q2, recency-weighted (half-life 4 quarters), plus per-firm caution "
                  "shrinkage (validation 2025Q3–Q4 and 2026 held out, recorded only)",
        "configuration": "shipped theories (config/theories.json)", "theoriesOn": theories_on(theories), "seed": SEED, "origins": origins,
        "runs": res["runs"] + 1 + 2 * len(keys), "stopped": res["stopped"], "generations": res["generations"],
        "point": point, "posteriorMean": post, "sampled": sampled, "inert": inert, "prior": prior, "summary": summary,
        "particles": res["particles"],
    }
    write_json(path, out, indent=2, ascii_only=True)
    print(f"abc: {out['runs']} runs in {time.time() - t0:.0f}s, stopped on {res['stopped']}; "
          f"weighted mean fit {post['fit']:.2f}% validation {post['validation']:.2f}% held out {post['holdout']:.2f}% "
          f"(One path {point['fit']:.2f} / {point['validation']:.2f} / {point['holdout']:.2f})")
    return out


def run_abc_cli(workers: int) -> dict:
    engines = [Engine() for _ in range(workers)]
    try:
        for e in engines:
            e.__enter__()
        return run_abc(engines)
    finally:
        for e in engines:
            e.close()

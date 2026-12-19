"""`aidm estimates`: data/build/estimates.json (read by src/engine/estimates.ts)."""
from __future__ import annotations

import json
from pathlib import Path

from ..backtest.scoring import ALL_ORIGINS
from ..engine import Engine
from ..jsonio import write_json
from .conditions import estimate
from .government import fit
from .politics import estimate as politics_estimate
from .keys import COMBOS, EXTRA_CONDITIONS, EXTRA_GOVERNMENT
from .realisation import realisation_steps
from .restraint import restraint_estimates

ROOT = Path(__file__).resolve().parents[3]


def build_estimates(engine: Engine, build_dir: Path = ROOT / "data" / "build") -> dict:
    keys = engine.request("pipeline_keys", origins=ALL_ORIGINS)
    params = json.loads((ROOT / "config" / "engine-params.json").read_text())
    prior_sd = params["govPriorSd"]["value"]
    pairs = list(dict.fromkeys([(keys["latest"], keys["baselineStart"]), *map(tuple, keys["pairs"]), *EXTRA_GOVERNMENT]))
    government = {f"{a}|{s}|{c}": fit(engine.request("government_rows", asOf=a, start=s, combo=c), prior_sd)
                  for a, s in pairs for c in COMBOS}
    dates = list(dict.fromkeys([keys["latest"], *EXTRA_CONDITIONS]))
    k = params["holdLastRangeK"]["value"]
    conditions = {d: {cid: estimate(inp, k) for cid, inp in engine.request("condition_inputs", asOf=d).items()} for d in dates}
    # Restraint (design 2026-12-19): demand and investor estimates at every date a run can start from.
    r_dates = list(dict.fromkeys([*dates, *(a for a, _ in pairs)]))
    lab = {d: engine.request("condition_inputs", asOf=d).get("aiSpend", {}).get("points", []) for d in r_dates}  # lab revenue history
    restraint = restraint_estimates(build_dir, r_dates, lab)
    deals = json.loads((build_dir / "deals.json").read_text())
    series = json.loads((build_dir / "series.json").read_text())
    # Politics (design 2026-12-19): state shares per power region and the local block/delay rate at the same dates.
    pol = json.loads((build_dir / "politics.json").read_text())
    facts = json.loads((build_dir / "financials.json").read_text())
    region_states = json.loads((ROOT / "config" / "region-states.json").read_text())
    politics = {d: politics_estimate(pol, series, facts, region_states, d, params["politicsPipelineYears"]["value"],
                                     params["politicsLocalDelayQuarters"]["value"]) for d in r_dates}
    out = {"realisation": realisation_steps(deals, series), "conditions": conditions, "government": government, **restraint,
           "politics": politics}
    write_json(build_dir / "estimates.json", out)
    print(f"estimates: {len(government)} export-policy fits, conditions at {len(dates)} date(s), "
          f"{len(out['realisation'])} realisation steps")
    return out

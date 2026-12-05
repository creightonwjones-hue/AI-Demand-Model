"""Quarterly facts from SEC company facts (port of src/data/xbrl.ts). Every filing version of a period is kept
(restatements get a later asKnownAt). Per metric, quarter and filing, the highest-priority tag with a value wins."""
from __future__ import annotations

import json
from pathlib import Path

from . import schema
from .jsutil import collate_key
from .quarters import add_days, calendar_quarter_for, instant_quarter, weeks_between

ALLOWED_FORMS = {"10-Q", "10-K", "10-Q/A", "10-K/A"}
MONEY_UNITS = ["USD", "USD/shares"]
METRIC_UNITS = {"dilutedShares": ["shares"]}
STOCK_METRICS = {"cash", "longTermDebt", "accountsReceivable", "remainingPerformanceObligations", "bookEquity", "publicFloat"}
NO_DECUMULATION = {"epsDiluted", "dilutedShares"}  # per-share values and averages are not additive over time
NO_MISTAG_FILTER = {"dilutedShares"}  # a quarter equal to the year-to-date average is normal for an average

is_quarter = lambda w: 12 <= w <= 14
is_half = lambda w: 25 <= w <= 27
is_nine = lambda w: 38 <= w <= 40
is_annual = lambda w: 51 <= w <= 53


def load_metric_map(path: str | Path = "config/sec-metrics.json") -> dict:
    m = json.loads(Path(path).read_text())
    for k in m:
        if k not in schema.METRICS:
            raise ValueError(f"config/sec-metrics.json: unknown metric {k}")
    return m


def _raw_ok(item) -> bool:
    if not isinstance(item, dict):
        return False
    if "start" in item and not isinstance(item["start"], str):
        return False
    return (isinstance(item.get("end"), str) and schema._is_num(item.get("val")) and isinstance(item.get("accn"), str)
            and isinstance(item.get("form"), str) and isinstance(item.get("filed"), str))


def _jskey(v) -> str:
    """String(v) of a number, for the duplicate key (so 1 and 1.0 are the same, as in JavaScript)."""
    from ..jsonio import js_number
    return js_number(float(v))


def raw_facts_for(doc: dict, taxonomy: str, tag: str, units_allowed: list[str]) -> list[dict]:
    units = ((doc.get("facts") or {}).get(taxonomy) or {}).get(tag, {}).get("units")
    if not units:
        return []
    seen, out = set(), []
    for unit in units_allowed:
        for item in units.get(unit, []) or []:
            if not _raw_ok(item) or item["form"] not in ALLOWED_FORMS:
                continue
            f = {k: item[k] for k in ["start", "end", "val", "accn", "form", "filed"] if k in item}
            key = f"{f.get('start', '')}|{f['end']}|{_jskey(f['val'])}|{f['filed']}"
            if key in seen:
                continue
            seen.add(key)
            out.append(f)
    return out


def make_fact(entity: dict, metric: str, tag: str, ps: str, pe: str, weeks: int, value, derived: bool, filing: dict,
              quarter: str | None = None) -> dict:
    cik = str(int(entity["cik"]))
    return {"entityId": entity["id"], "metric": metric, "tag": tag, "quarter": quarter or calendar_quarter_for(ps, pe),
            "periodStart": ps, "periodEnd": pe, "weeks": weeks, "value": value, "derived": derived, "asKnownAt": filing["filed"],
            "form": filing["form"],
            "source": {"url": f"https://www.sec.gov/Archives/edgar/data/{cik}/{filing['accn'].replace('-', '')}/",
                       "title": f"{entity['name']} {filing['form']} filed {filing['filed']} (accn {filing['accn']})",
                       "retrieved": filing["filed"], "status": "primary-filing"}}


def _group(items, key) -> dict:
    out: dict = {}
    for it in items:
        out.setdefault(key(it), []).append(it)
    return out


def stock_facts(raw: list[dict], entity: dict, metric: str, tag: str) -> dict:
    """Instants → the quarter ending on the instant (latest instant in the quarter wins)."""
    out = {}
    for q, fs in _group([f for f in raw if "start" not in f], lambda f: instant_quarter(f["end"])).items():
        last = fs[0]["end"]
        for f in fs:
            if f["end"] > last:
                last = f["end"]
        out[q] = [make_fact(entity, metric, tag, f["end"], f["end"], 0, f["val"], False, f, q) for f in fs if f["end"] == last]
    return out


long_key = lambda f: f"{f['accn']}|{f['end']}|{_jskey(f['val'])}"


def long_duration_keys(raws: list[dict]) -> set[str]:
    """Facts of 25+ weeks, across a metric's tags: a "3-month" fact with the same filing, end and value is a mis-tagged
    year-to-date total (e.g. Oracle's FY22 10-K)."""
    return {long_key(f) for f in raws if "start" in f and weeks_between(f["start"], f["end"]) >= 25}


def flow_facts(raw: list[dict], entity: dict, metric: str, tag: str, long_keys: set[str]) -> dict:
    """3-month facts where present, else de-cumulated year-to-date facts (half − quarter, nine − half, annual − nine)."""
    durations = [{**f, "weeks": weeks_between(f["start"], f["end"])} for f in raw if "start" in f]
    durations = [f for f in durations if not (is_quarter(f["weeks"]) and long_key(f) in long_keys)]
    direct: dict = {}
    for f in durations:
        if is_quarter(f["weeks"]):
            fact = make_fact(entity, metric, tag, f["start"], f["end"], f["weeks"], f["val"], False, f)
            direct.setdefault(fact["quarter"], []).append(fact)
    if metric in NO_DECUMULATION:
        return direct
    by_period = _group(durations, lambda f: f"{f['start']}|{f['end']}")
    for vs in by_period.values():
        vs.sort(key=lambda f: collate_key(f["filed"]))
    derived: dict = {}
    for is_larger, is_smaller in [(is_half, is_quarter), (is_nine, is_half), (is_annual, is_nine)]:
        for versions in by_period.values():
            larger0 = versions[0]
            if not is_larger(larger0["weeks"]):
                continue
            component = next((v for v in by_period.values() if v[0]["start"] == larger0["start"]
                              and v[0]["end"] < larger0["end"] and is_smaller(v[0]["weeks"])), None)
            if component is None:
                continue
            ps, pe = add_days(component[0]["end"], 1), larger0["end"]
            weeks = weeks_between(ps, pe)
            if not is_quarter(weeks):
                continue
            quarter = calendar_quarter_for(ps, pe)
            if quarter in direct:
                continue  # a reported 3-month fact wins
            for larger in versions:
                known = [c for c in component if c["filed"] <= larger["filed"]]
                comp = known[-1] if known else component[0]
                later = comp if comp["filed"] > larger["filed"] else larger
                derived.setdefault(quarter, []).append(
                    make_fact(entity, metric, tag, ps, pe, weeks, larger["val"] - comp["val"], True, later))
    for q, fs in derived.items():
        direct[q] = fs
    return direct


def extract_quarterly(doc: dict, entity: dict, metric_map: dict) -> list[dict]:
    if not entity.get("cik"):
        raise ValueError(f"entity {entity['id']} has no CIK")
    if not isinstance(doc, dict) or not isinstance(doc.get("facts"), dict):
        raise ValueError("company facts: expected an object with facts")
    out = []
    for metric in schema.METRICS:
        taxonomies = metric_map.get(metric)
        if not taxonomies:
            continue
        chosen: dict = {}
        tagged = [(tag, raw_facts_for(doc, tax, tag, METRIC_UNITS.get(metric, MONEY_UNITS)))
                  for tax, tags in taxonomies.items() for tag in tags]
        keys = long_duration_keys([f for _, raw in tagged for f in raw])
        for tag, raw in tagged:
            if not raw:
                continue
            per_q = stock_facts(raw, entity, metric, tag) if metric in STOCK_METRICS \
                else flow_facts(raw, entity, metric, tag, set() if metric in NO_MISTAG_FILTER else keys)
            per_filing = _group([f for fs in per_q.values() for f in fs], lambda f: f"{f['quarter']}|{f['source']['url']}")
            for k, fs in per_filing.items():
                prev = chosen.get(k)
                # First tag in priority order wins, but an all-zero value never beats a non-zero one in the same filing.
                if prev is None or (all(f["value"] == 0 for f in prev) and any(f["value"] != 0 for f in fs)):
                    chosen[k] = fs
        for fs in chosen.values():
            out.extend(fs)
    out.sort(key=lambda f: (collate_key(f["metric"]), collate_key(f["quarter"]), collate_key(f["asKnownAt"])))
    return out


def value_as_of(facts: list[dict], entity_id: str, metric: str, quarter: str, as_of: str) -> dict | None:
    best = None
    for f in facts:
        if f["entityId"] != entity_id or f["metric"] != metric or f["quarter"] != quarter or f["asKnownAt"] > as_of:
            continue
        if best is None or f["asKnownAt"] >= best["asKnownAt"]:
            best = f
    return best

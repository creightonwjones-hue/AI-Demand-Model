"""Input loaders (ports of src/data/load-entities.ts, series.ts, manual-financials.ts, deals.ts, sites.ts, coverage.ts)."""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

from . import schema
from .csvjs import parse_csv
from .jsutil import collate_key
from .quarters import add_days, calendar_quarter_for, instant_quarter, quarter_range, weeks_between

ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
NUMBER = re.compile(r"^-?\d+(\.\d+)?$")


def _num(s: str) -> float | int:
    """Number(s) for a plain decimal: an integer stays an int (prints the same in JSON)."""
    v = float(s)
    return int(v) if v.is_integer() and "." not in s and abs(v) < 2**53 else v


# ---- entities
def load_entities(path: str | Path = "config/entities.json") -> list[dict]:
    raw = json.loads(Path(path).read_text())
    out, seen = [], set()
    for i, e in enumerate(raw):
        ent = schema.entity(e, str(i))
        if ent["id"] in seen:
            raise ValueError(f"duplicate entity id: {ent['id']}")
        seen.add(ent["id"])
        out.append(ent)
    return out


# ---- series
SERIES_COLUMNS = ["series_id", "name", "unit", "provider", "kind", "date", "value", "as_known_at", "source_url",
                  "source_title", "retrieved", "status"]


def parse_number(raw: str | None, what: str) -> float | int:
    s = (raw or "").strip()
    if not NUMBER.match(s):
        raise ValueError(f'{what}: invalid value "{raw or ""}" (expected a plain number)')
    return _num(s)


def _iso(raw: str | None, what: str) -> str:
    s = (raw or "").strip()
    if not ISO.match(s):
        raise ValueError(f'{what}: invalid date "{raw or ""}" (expected YYYY-MM-DD)')
    return s


def build_series(rows: list[dict[str, str]]) -> list[dict]:
    """Manual series rows → one series per series_id, points sorted by date, the latest point's source as the series
    source. Rejects mixed providers or metadata, duplicate dates, bad numbers, dates or statuses, and look-ahead."""
    by_id: dict[str, dict] = {}
    for idx, r in enumerate(rows):
        where = f"series row {idx + 2} ({r.get('series_id', '?')})"
        for c in SERIES_COLUMNS:
            if c not in r:
                raise ValueError(f"{where}: missing column {c}")
        sid = r["series_id"].strip()
        if not sid:
            raise ValueError(f"{where}: empty series_id")
        provider = r["provider"].strip()
        if not provider:
            raise ValueError(f"{where}: empty provider")
        meta = {"id": sid, "name": r["name"].strip(), "unit": r["unit"].strip(), "provider": provider, "kind": r["kind"].strip()}
        date, known = _iso(r["date"], where), _iso(r["as_known_at"], where)
        if known < date:
            raise ValueError(f"{where}: as_known_at {known} is before date {date} (look-ahead)")
        src = {"url": r["source_url"].strip(), "retrieved": _iso(r["retrieved"], where), "status": r["status"].strip()}
        if r["source_title"].strip():
            src = {"url": src["url"], "title": r["source_title"].strip(), "retrieved": src["retrieved"], "status": src["status"]}
        point = {"date": date, "value": parse_number(r["value"], where), "asKnownAt": known,
                 "source": schema.source_ref(src, f"{where} source")}
        acc = by_id.get(sid)
        if acc is None:
            by_id[sid] = {"meta": meta, "points": [point]}
            continue
        if acc["meta"]["provider"] != provider:
            raise ValueError(f'series {sid} mixes providers: "{acc["meta"]["provider"]}" and "{provider}"')
        for k in ["name", "unit", "kind"]:
            if acc["meta"][k] != meta[k]:
                raise ValueError(f'series {sid} has inconsistent {k}: "{acc["meta"][k]}" vs "{meta[k]}"')
        if any(p["date"] == date for p in acc["points"]):
            raise ValueError(f"series {sid} has a duplicate point on {date}")
        acc["points"].append(point)
    out = []
    for acc in by_id.values():
        pts = sorted(acc["points"], key=lambda p: collate_key(p["date"]))
        out.append(schema.series({**acc["meta"], "source": pts[-1]["source"], "points": pts}))
    return sorted(out, key=lambda s: collate_key(s["id"]))


def load_manual_series(text: str) -> list[dict]:
    return build_series(parse_csv(text))


def fred_to_series(sid: str, text: str, meta: dict) -> dict:
    """FRED graph CSV → series; "." and empty cells skipped; asKnownAt = observation date + lagDays."""
    lag = meta["lagDays"]
    if not isinstance(lag, int) or lag < 0:
        raise ValueError(f"FRED {sid}: lagDays must be a non-negative integer, got {lag}")
    rows = parse_csv(text)
    points = []
    for r in rows:
        if sid not in r:
            raise ValueError(f"FRED CSV has no column for {sid}")
        date = r["observation_date"] if "observation_date" in r else r.get("DATE")
        raw = (r.get(sid) or "").strip()
        if raw in (".", ""):
            continue
        day = _iso(date, f"FRED {sid}")
        points.append({"date": day, "value": parse_number(raw, f"FRED {sid} {date}"), "asKnownAt": add_days(day, lag)})
    if not rows:
        header = (text.splitlines() or [""])[0]
        if sid not in header.split(","):
            raise ValueError(f"FRED CSV has no column for {sid}")
    points.sort(key=lambda p: collate_key(p["date"]))
    return schema.series({"id": sid, "name": meta["name"], "unit": meta["unit"], "provider": "FRED", "kind": meta["kind"],
                          "source": {"url": f"https://fred.stlouisfed.org/series/{sid}", "title": f"FRED {sid}",
                                     "retrieved": meta["retrieved"], "status": "secondary"}, "points": points})


# ---- manual financials (foreign units per USD; DEXUSEU inverted)
INSTANT_LOOKBACK_DAYS = 7
FX_CURRENCIES = ["TWD", "KRW", "EUR"]
FIN_COLUMNS = ["entity_id", "metric", "segment", "period_start", "period_end", "value", "currency", "as_known_at",
               "source_url", "source_title", "retrieved", "status"]


def build_fx_table(dextaus: dict, dexkous: dict, dexuseu: dict) -> dict[str, list[dict]]:
    for s, want in [(dextaus, "DEXTAUS"), (dexkous, "DEXKOUS"), (dexuseu, "DEXUSEU")]:
        if s["id"] != want:
            raise ValueError(f"expected FRED {want}, got {s['id']}")
    plain = lambda s: [{"date": p["date"], "value": p["value"]} for p in s["points"]]
    return {"TWD": plain(dextaus), "KRW": plain(dexkous), "EUR": [{"date": p["date"], "value": 1 / p["value"]} for p in dexuseu["points"]]}


def fx_rate_for(fx: dict, currency: str, start: str, end: str) -> float:
    pts = fx[currency]
    if start == end:
        lo = add_days(end, -INSTANT_LOOKBACK_DAYS)
        hits = sorted((p for p in pts if lo <= p["date"] <= end), key=lambda p: collate_key(p["date"]))
        if not hits:
            raise ValueError(f"no {currency} FX rate on or within {INSTANT_LOOKBACK_DAYS} days before {end}")
        return hits[-1]["value"]
    inside = [p for p in pts if start <= p["date"] <= end]
    if not inside:
        raise ValueError(f"no {currency} FX rate between {start} and {end}")
    total = 0.0
    for p in inside:
        total += p["value"]
    return total / len(inside)


def load_manual_financials(text: str, entities: list[dict], fx: dict) -> list[dict]:
    known = {e["id"] for e in entities}
    out = []
    for idx, r in enumerate(parse_csv(text)):
        where = f"financials row {idx + 2} ({r.get('entity_id', '?')} {r.get('metric', '?')})"
        for c in FIN_COLUMNS:
            if c not in r:
                raise ValueError(f"{where}: missing column {c}")
        eid = r["entity_id"].strip()
        if eid not in known:
            raise ValueError(f'{where}: unknown entity "{eid}"')
        metric = r["metric"].strip()
        if metric not in schema.METRICS:
            raise ValueError(f"{where}: unknown metric {metric}")
        cur = r["currency"].strip()
        if not cur:
            raise ValueError(f"{where}: missing currency")
        if cur != "USD" and cur not in FX_CURRENCIES:
            raise ValueError(f'{where}: unsupported currency "{cur}"')
        ps, pe, known_at = r["period_start"].strip(), r["period_end"].strip(), r["as_known_at"].strip()
        if known_at < pe:
            raise ValueError(f"{where}: as_known_at {known_at} is before period_end {pe} (look-ahead)")
        instant = ps == pe
        weeks = 0 if instant else weeks_between(ps, pe)
        if not instant and not (12 <= weeks <= 14):
            raise ValueError(f"{where}: period {ps}..{pe} is {weeks} weeks, not a quarter or an instant")
        quarter = instant_quarter(pe) if instant else calendar_quarter_for(ps, pe)
        original = parse_number(r["value"], where)
        seg = r["segment"].strip()
        src = {"url": r["source_url"].strip(), **({"title": r["source_title"].strip()} if r["source_title"].strip() else {}),
               "retrieved": r["retrieved"].strip(), "status": r["status"].strip()}
        f = {"entityId": eid, "metric": metric, **({"segment": seg} if seg else {}), "quarter": quarter, "periodStart": ps,
             "periodEnd": pe, "weeks": weeks, "value": original, "derived": False, "asKnownAt": known_at,
             "source": schema.source_ref(src, where)}
        if cur != "USD":
            rate = fx_rate_for(fx, cur, ps, pe)
            f.update({"value": original / rate, "originalCurrency": cur, "originalValue": original, "fxRate": rate})
        out.append(schema.fact(f, where))
    return out


# ---- deals
def load_deals(path: str | Path, entities: list[dict]) -> list[dict]:
    rows = json.loads(Path(path).read_text())
    if not isinstance(rows, list):
        raise ValueError(f"{path}: expected an array of deals")
    known = {e["id"] for e in entities}
    seen, out = set(), []
    for i, row in enumerate(rows):
        label = row["id"] if isinstance(row, dict) and isinstance(row.get("id"), str) else f"#{i}"
        try:
            d = schema.deal(row)
        except schema.SchemaError as e:
            raise ValueError(f"deal {label}: invalid record: {e}") from None
        if d["id"] in seen:
            raise ValueError(f"duplicate deal id: {d['id']}")
        seen.add(d["id"])
        for role, ids in [("payers", d["payers"]), ("payees", d["payees"]), ("guarantors", d["guarantors"]),
                          ("vehicle", [d["vehicle"]] if "vehicle" in d else [])]:
            for x in ids:
                if x not in known:
                    raise ValueError(f"deal {d['id']}: unknown entity '{x}' in {role}")
        out.append(d)
    return out


# ---- sites (Step A)
SITE_COLUMNS = ["site_id", "owner", "region", "mw", "connection", "expected_energised", "energised_mw", "as_known_at",
                "source_url", "source_title", "retrieved", "status"]
URL = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*://\S+$")


def load_sites(text: str, entity_ids: set[str], region_ids: set[str]) -> list[dict]:
    out = []
    for i, r in enumerate(parse_csv(text)):
        where = f"sites row {i + 2} ({r.get('site_id', '?')})"
        for c in SITE_COLUMNS:
            if c not in r:
                raise ValueError(f"{where}: missing column {c}")
        for c in ["expected_energised", "as_known_at", "retrieved"]:
            if not (c == "expected_energised" and r[c].strip() == "") and not ISO.match(r[c].strip()):
                raise ValueError(f'{where}: {c} is not a YYYY-MM-DD date: "{r[c]}"')

        def num(c: str):
            s = r[c].strip()
            try:
                v = float(s)
            except ValueError:
                v = math.nan
            if s == "" or not math.isfinite(v):
                raise ValueError(f'{where}: {c} is not a number: "{r[c]}"')
            return int(v) if v.is_integer() else v
        owner, region = r["owner"].strip(), r["region"].strip()
        if owner not in entity_ids:
            raise ValueError(f"{where}: unknown owner {owner} (not in config/entities.json)")
        if region not in region_ids:
            raise ValueError(f"{where}: unknown region {region} (not in config/power-regions.json)")
        mw, energised = num("mw"), num("energised_mw")
        if energised > mw:
            raise ValueError(f"{where}: energised_mw {energised} exceeds mw {mw}")
        conn, status = r["connection"].strip(), r["status"].strip()
        if conn not in ["firm", "non-firm", "onsite"] or status not in schema.STATUSES or mw <= 0 or energised < 0 \
                or not URL.match(r["source_url"].strip()) or not r["source_title"].strip() or not r["site_id"].strip():
            raise ValueError(f"{where}: invalid connection, status, mw, url or title")
        state = (r.get("state") or "").strip()
        if state and not re.match(r"^[A-Z]{2}$", state):
            raise ValueError(f'{where}: state must be a two-letter code or empty: "{state}"')
        row = {"siteId": r["site_id"].strip(), "owner": owner, "region": region}
        if state:
            row["state"] = state
        row.update({"mw": mw, "connection": conn})
        if r["expected_energised"].strip():
            row["expectedEnergised"] = r["expected_energised"].strip()
        row.update({"energisedMw": energised, "asKnownAt": r["as_known_at"].strip(), "sourceUrl": r["source_url"].strip(),
                    "sourceTitle": r["source_title"].strip(), "retrieved": r["retrieved"].strip(), "status": status})
        out.append(row)
    return out


# ---- coverage
def coverage_report(entities: list[dict], facts: list[dict], start: str, end: str) -> list[dict]:
    """Per entity and metric: first/last quarter with a fact in [start, end], quarters missing between (never filled),
    unverified facts. segmentRevenue rows only where facts exist."""
    window = set(quarter_range(start, end))
    by_key: dict[str, list[dict]] = {}
    for f in facts:
        if f["quarter"] in window:
            by_key.setdefault(f"{f['entityId']}|{f['metric']}", []).append(f)
    out = []
    for e in entities:
        for metric in schema.METRICS:
            fs = by_key.get(f"{e['id']}|{metric}", [])
            if metric == "segmentRevenue" and not fs:
                continue
            have = {f["quarter"] for f in fs}
            unverified = sum(1 for f in fs if f["source"]["status"] == "unverified")
            if not have:
                out.append({"entityId": e["id"], "metric": metric, "gaps": [], "unverifiedCount": unverified})
                continue
            s = sorted(have, key=collate_key)
            out.append({"entityId": e["id"], "metric": metric, "firstQuarter": s[0], "lastQuarter": s[-1],
                        "gaps": [q for q in quarter_range(s[0], s[-1]) if q not in have], "unverifiedCount": unverified})
    return out

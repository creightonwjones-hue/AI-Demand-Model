"""Political data (politics design §8): party control, governor positions, enacted policies and federal bills, one sourced
row each, from data/manual/politics.csv; and the model's state list (states with a data-centre load share and a price)."""
from __future__ import annotations

import re

from . import schema
from .csvjs import parse_csv

COLUMNS = ["jurisdiction", "kind", "date", "value", "detail", "as_known_at", "source_url", "source_title", "retrieved",
           "status"]
KINDS = ["control", "position", "policy", "bill"]
CONTROL_VALUES = ["D", "R", "split"]
CONTROL_SEATS = ["governor", "upper", "lower", "president"]
POLICIES = ["conditions", "pause", "loosen", "grid-cost", "permitting", "preempt"]
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
URL = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*://\S+$")
STATE = re.compile(r"^[A-Z]{2}$")


def load_politics(text: str) -> list[dict]:
    out = []
    for i, r in enumerate(parse_csv(text)):
        where = f"politics row {i + 2} ({r.get('jurisdiction', '?')} {r.get('kind', '?')} {r.get('date', '?')})"
        for c in COLUMNS:
            if c not in r:
                raise ValueError(f"{where}: missing column {c}")
        v = {c: r[c].strip() for c in COLUMNS}
        if v["jurisdiction"] != "us" and not STATE.match(v["jurisdiction"]):
            raise ValueError(f'{where}: jurisdiction must be "us" or a two-letter state, got "{v["jurisdiction"]}"')
        if v["kind"] not in KINDS:
            raise ValueError(f'{where}: kind must be one of {KINDS}, got "{v["kind"]}"')
        for c in ["date", "as_known_at", "retrieved"]:
            if not ISO.match(v[c]):
                raise ValueError(f'{where}: {c} is not a YYYY-MM-DD date: "{v[c]}"')
        if v["as_known_at"] > v["retrieved"]:
            raise ValueError(f"{where}: as_known_at {v['as_known_at']} is after retrieved {v['retrieved']}")
        if v["status"] not in schema.STATUSES or not URL.match(v["source_url"]) or not v["source_title"] or not v["detail"]:
            raise ValueError(f"{where}: invalid status, url, title or empty detail")
        kind, value = v["kind"], v["value"]
        if kind == "control":
            if value not in CONTROL_VALUES or v["detail"].split()[0] not in CONTROL_SEATS:
                raise ValueError(f"{where}: control needs value in {CONTROL_VALUES} and detail starting with one of {CONTROL_SEATS}")
            if v["detail"].split()[0] == "president" and v["jurisdiction"] != "us":
                raise ValueError(f"{where}: president control belongs to jurisdiction us")
        elif kind == "position":
            try:
                x = float(value)
            except ValueError:
                x = float("nan")
            if not -1 <= x <= 1:
                raise ValueError(f'{where}: position must be a number in [-1, 1], got "{value}"')
        elif kind == "policy" and value not in POLICIES:
            raise ValueError(f'{where}: policy must be one of {POLICIES}, got "{value}"')
        elif kind == "bill" and (v["jurisdiction"] != "us" or not value):
            raise ValueError(f"{where}: a bill is federal (jurisdiction us) and needs a status value")
        out.append({"jurisdiction": v["jurisdiction"], "kind": kind, "date": v["date"], "value": value, "detail": v["detail"],
                    "asKnownAt": v["as_known_at"], "sourceUrl": v["source_url"], "sourceTitle": v["source_title"],
                    "retrieved": v["retrieved"], "status": v["status"]})
    return sorted(out, key=lambda x: (x["date"], x["jurisdiction"], x["kind"]))


def model_states(series: list[dict]) -> list[str]:
    """States the model gives a player: those with both a data-centre load share and an electricity price series."""
    ids = {s["id"] for s in series}
    return sorted(m.group(1).upper() for i in ids if (m := re.match(r"^dc-load-share-([a-z]{2})$", i))
                  and f"elec-price-{m.group(1)}" in ids)


def build_politics(text: str, series: list[dict]) -> dict:
    return {"rows": load_politics(text), "states": model_states(series)}

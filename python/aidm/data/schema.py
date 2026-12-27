"""Record checks reproducing src/data/schema.ts (zod) exactly: the output keeps zod's key order, leaves out absent
optional keys, drops unknown keys where zod strips them and rejects them where zod is strict (deals)."""
from __future__ import annotations

import re

ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
QUARTER = re.compile(r"^\d{4}Q[1-4]$")
KEBAB = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
STATUSES = ["primary-filing", "primary-company", "secondary", "unverified"]
LAYERS = ["money", "labs", "financing", "cloud", "chips", "supply"]
KINDS = ["public-company", "private-company", "spv", "lender", "aggregate", "government"]
METRICS = ["revenue", "capex", "operatingCashFlow", "cash", "longTermDebt", "netIncome", "epsDiluted",
           "accountsReceivable", "grossProfit", "segmentRevenue", "dilutedShares", "remainingPerformanceObligations",
           "bookEquity", "publicFloat", "depreciation", "operatingIncome"]
DEAL_TYPES = ["compute-lease", "chip-purchase", "equity", "loan", "spv-financing", "capacity-guarantee", "warrants", "jv",
              "buyer-of-last-resort", "other"]
DEAL_STATUSES = ["announced", "active", "expanded", "delayed", "renegotiated", "cancelled", "replaced", "completed"]
TRI = ["yes", "no", "unknown"]


class SchemaError(ValueError):
    """A record failed its schema; the message gives the path and the problem."""


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _check(cond: bool, path: str, msg: str) -> None:
    if not cond:
        raise SchemaError(f"{path or '(root)'}: {msg}")


def _shape(d: dict, fields: list[tuple[str, str, bool]], path: str, strict: bool) -> dict:
    """fields: (name, kind, required); kind is 'str', 'num', 'bool', 'iso', 'quarter', or an enum list name."""
    _check(isinstance(d, dict), path, "expected object")
    if strict:
        extra = [k for k in d if k not in {f[0] for f in fields}]
        _check(not extra, path, f"Unrecognized key(s) in object: {', '.join(repr(k) for k in extra)}")
    out = {}
    for name, kind, required in fields:
        p = f"{path}.{name}" if path else name
        if name not in d or d[name] is None:
            _check(not required, p, "Required")
            continue
        v = d[name]
        if kind == "str":
            _check(isinstance(v, str), p, "Expected string")
        elif kind == "num":
            _check(_is_num(v), p, "Expected number")
        elif kind == "bool":
            _check(isinstance(v, bool), p, "Expected boolean")
        elif kind == "iso":
            _check(isinstance(v, str) and bool(ISO.match(v)), p, "expected YYYY-MM-DD")
        elif kind == "quarter":
            _check(isinstance(v, str) and bool(QUARTER.match(v)), p, "expected YYYYQn")
        elif kind == "obj":
            _check(isinstance(v, dict), p, "Expected object")
        elif kind == "list":
            _check(isinstance(v, list), p, "Expected array")
        elif isinstance(kind, list):
            _check(v in kind, p, f"Invalid enum value. Expected {' | '.join(repr(x) for x in kind)}, received {v!r}")
        out[name] = v
    return out


def source_ref(d: dict, path: str = "") -> dict:
    return _shape(d, [("url", "str", True), ("title", "str", False), ("retrieved", "iso", True), ("status", STATUSES, True)], path, False)


def entity(d: dict, path: str = "") -> dict:
    e = _shape(d, [("id", "str", True), ("name", "str", True), ("layer", LAYERS, True), ("group", "str", False),
                   ("kind", KINDS, True), ("ticker", "str", False), ("cik", "str", False), ("xbrl", "bool", True),
                   ("currency", ["USD", "TWD", "KRW", "EUR"], True)], path, False)
    _check(bool(KEBAB.match(e["id"])), f"{path}.id" if path else "id", "expected kebab-case")
    if "cik" in e:
        _check(bool(re.match(r"^\d{10}$", e["cik"])), f"{path}.cik" if path else "cik", "expected 10 digits")
    return e


def fact(d: dict, path: str = "") -> dict:
    f = _shape(d, [("entityId", "str", True), ("metric", METRICS, True), ("tag", "str", False), ("segment", "str", False),
                   ("quarter", "quarter", True), ("periodStart", "iso", True), ("periodEnd", "iso", True), ("weeks", "num", True),
                   ("value", "num", True), ("originalCurrency", "str", False), ("originalValue", "num", False),
                   ("fxRate", "num", False), ("derived", "bool", True), ("asKnownAt", "iso", True), ("form", "str", False),
                   ("source", "obj", True)], path, False)
    f["source"] = source_ref(d["source"], f"{path}.source" if path else "source")
    return f


def series_point(d: dict, path: str = "") -> dict:
    p = _shape(d, [("date", "iso", True), ("value", "num", True), ("asKnownAt", "iso", True), ("source", "obj", False)], path, False)
    if "source" in p:
        p["source"] = source_ref(d["source"], f"{path}.source")
    return p


def series(d: dict, path: str = "") -> dict:
    s = _shape(d, [("id", "str", True), ("name", "str", True), ("unit", "str", True), ("provider", "str", True),
                   ("kind", ["condition", "indicator", "consensus", "guidance", "bust"], True), ("source", "obj", True),
                   ("points", "list", True)], path, False)
    s["source"] = source_ref(d["source"], f"{path}.source" if path else "source")
    s["points"] = [series_point(x, f"{path}.points.{i}" if path else f"points.{i}") for i, x in enumerate(d["points"])]
    return s


def deal(d: dict) -> dict:
    out = _shape(d, [("id", "str", True), ("name", "str", True), ("payers", "list", True), ("payees", "list", True),
                     ("guarantors", "list", True), ("vehicle", "str", False), ("types", "list", True), ("announced", "iso", True),
                     ("signed", "iso", False), ("start", "iso", False), ("end", "iso", False), ("values", "obj", True),
                     ("terms", "obj", True), ("statusHistory", "list", True), ("sources", "list", True)], "", True)
    for k in ["payers", "payees", "guarantors"]:
        _check(isinstance(d[k], list) and all(isinstance(x, str) for x in d[k]), k, "Expected array of strings")
    _check(isinstance(d["types"], list), "types", "Expected array")
    for i, t in enumerate(d["types"]):
        _check(t in DEAL_TYPES, f"types.{i}", f"Invalid enum value, received {t!r}")
    out["values"] = _shape(d["values"], [(k, "num", False) for k in ["hardMinimumUsd", "ceilingUsd", "conditionalUsd", "estimateUsd"]], "values", True)
    out["terms"] = _shape(d["terms"], [("rate", "str", False), ("maturity", "str", False), ("recourse", ["recourse", "non-recourse", "unknown"], True),
                                       ("collateral", "str", False), ("takeOrPay", TRI, True), ("hellOrHighWater", TRI, True),
                                       ("terminationRights", "str", False), ("exclusivity", "str", False), ("ramp", ["linear"], False), ("notes", "str", False),
                                       ("asKnownAt", "iso", False)], "terms", True)
    hist = []
    for i, h in enumerate(d["statusHistory"]):
        e = _shape(h, [("date", "iso", True), ("asKnownAt", "iso", True), ("status", DEAL_STATUSES, True), ("note", "str", False)], f"statusHistory.{i}", False)
        _check(e["asKnownAt"] >= e["date"], f"statusHistory.{i}.asKnownAt", "asKnownAt is before date (known before it happened)")
        hist.append(e)
    out["statusHistory"] = hist
    out["sources"] = [source_ref(s, f"sources.{i}") for i, s in enumerate(d["sources"])]
    t = out["terms"].get("asKnownAt")
    _check(t is None or t >= out["announced"], "terms.asKnownAt", "terms.asKnownAt is before announced")
    return out

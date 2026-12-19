"""Cloud-segment revenue (restraint design 2026-12-19 §5.2: the demand series behind each hyperscaler's volatility and
drift). SEC company facts carry no segment dimensions, so `aidm data fetch-segments` reads each 10-Q/10-K XBRL instance
(www.sec.gov) and keeps the revenue reported for one business-segment member: AWS, Google Cloud, Microsoft Intelligent
Cloud. Meta has no cloud segment (its total revenue is used instead, in the estimates). The build turns the saved raw
items into quarterly facts with the usual de-cumulation (annual − nine months gives Q4)."""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

from .loaders import load_entities
from .xbrl import flow_facts

SEGMENT_LABEL = "AI demand proxy"
# Members in the order they were used. Alphabet renamed its member in 2023; Microsoft replaced Intelligent Cloud with
# Agents and Infra (Azure's new home) from its FY2027 Q1 10-Q. A renamed or redrawn segment keeps its own tag, so growth is
# only measured within one definition.
SEGMENT_MEMBERS = {"amazon": ["AmazonWebServicesSegmentMember"],
                   "alphabet": ["GoogleCloudSegmentMember", "GoogleCloudMember"],
                   "microsoft": ["IntelligentCloudMember", "AgentsAndInfraMember"]}
REVENUE_TAGS = ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues"]
FIRST_FILED = "2021-06-01"  # enough history for the 2022Q1 build window and its year-to-date de-cumulation
_X = "{http://www.xbrl.org/2003/instance}"
_DI = "{http://xbrl.org/2006/xbrldi}"


def _local(qname: str) -> str:
    return qname.split(":")[-1].strip()


def instance_segment_raw(xml_text: str, members: list[str], accn: str, form: str, filed: str) -> list[dict]:
    """Revenue facts whose context has exactly one dimension, a business-segment axis set to one of `members`, as
    company-facts style raw items carrying the member (the first revenue tag present wins)."""
    root = ET.fromstring(xml_text)
    contexts = {}
    for c in root.iter(f"{_X}context"):
        mems = [(_local(m.get("dimension", "")), _local(m.text or "")) for m in c.iter(f"{_DI}explicitMember")]
        if len(mems) != 1 or "Segment" not in mems[0][0] or mems[0][1] not in members:
            continue
        start, end = c.find(f".//{_X}startDate"), c.find(f".//{_X}endDate")
        if start is not None and end is not None:
            contexts[c.get("id")] = (start.text.strip(), end.text.strip(), mems[0][1])
    for tag in REVENUE_TAGS:
        out, seen = [], set()
        for el in root:
            if _local(el.tag.split("}")[-1]) != tag or el.get("contextRef") not in contexts or not (el.text or "").strip():
                continue
            start, end, member = contexts[el.get("contextRef")]
            if (start, end, member) in seen:
                continue
            seen.add((start, end, member))
            v = float(el.text)
            out.append({"start": start, "end": end, "val": int(v) if v.is_integer() else v, "accn": accn, "form": form,
                        "filed": filed, "member": member})
        if out:
            return out
    return []


def segment_facts(raw: list[dict], entity: dict) -> list[dict]:
    """Quarterly segment-revenue facts, labelled as the firm's AI demand proxy; one tag per segment member. Only each
    filing's own current-period facts are kept (those ending on the filing's latest end date): prior-year columns can be
    recast to a newer segment definition and would not mix with the original filings."""
    last_end: dict = {}
    for r in raw:
        last_end[r["accn"]] = max(last_end.get(r["accn"], ""), r["end"])
    raw = [r for r in raw if r["end"] == last_end[r["accn"]]]
    out = []
    for member in dict.fromkeys(r.get("member", "") for r in raw):
        items = [{k: v for k, v in r.items() if k != "member"} for r in raw if r.get("member", "") == member]
        tag = f"{REVENUE_TAGS[0]}|{member}" if member else REVENUE_TAGS[0]
        per_q = flow_facts(items, entity, "segmentRevenue", tag, set())
        out.extend({**f, "segment": SEGMENT_LABEL} for fs in per_q.values() for f in fs)
    return out


def _filings(companyfacts: dict) -> list[tuple[str, str, str]]:
    seen = {}
    for tax in companyfacts.get("facts", {}).values():
        for tag in tax.values():
            for items in tag.get("units", {}).values():
                for it in items:
                    if it.get("form") in ("10-Q", "10-K") and it.get("filed", "") >= FIRST_FILED:
                        seen[it["accn"]] = (it["accn"], it["form"], it["filed"])
    return sorted(seen.values(), key=lambda f: f[2])


def fetch_segments(root: Path) -> None:
    from .fetch import fetch_with_policy
    for e in [e for e in load_entities(root / "config" / "entities.json") if e["id"] in SEGMENT_MEMBERS]:
        cf = json.loads((root / "data" / "raw" / "sec" / f"{e['ticker']}_companyfacts.json").read_text())
        cik = str(int(e["cik"]))
        raw: list[dict] = []
        for accn, form, filed in _filings(cf):
            base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn.replace('-', '')}/"
            items = json.loads(fetch_with_policy(base + "index.json"))["directory"]["item"]
            names = [i["name"] for i in items]
            inst = [n for n in names if n.endswith("_htm.xml")] or \
                   [n for n in names if n.endswith(".xml") and not n.startswith(("FilingSummary", "Financial_Report"))
                    and not any(n.endswith(s) for s in ("_cal.xml", "_def.xml", "_lab.xml", "_pre.xml"))]
            if not inst:
                print(f"{e['id']} {accn}: no XBRL instance, skipped")
                continue
            got = instance_segment_raw(fetch_with_policy(base + inst[0]), SEGMENT_MEMBERS[e["id"]], accn, form, filed)
            print(f"{e['id']} {form} {filed}: {len(got)} segment facts")
            raw.extend(got)
        out = root / "data" / "raw" / "sec" / f"{e['ticker']}_segments.json"
        out.write_text(json.dumps(raw, indent=1) + "\n", encoding="utf-8")
        print(f"{out}: {len(raw)} raw segment facts")

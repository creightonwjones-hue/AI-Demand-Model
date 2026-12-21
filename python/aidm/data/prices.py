"""`aidm data fetch-prices`: daily adjusted closes for the four cash-funded hyperscalers and the S&P 500 (Yahoo Finance
chart API, allowed for this purpose 2026-12-19), and their earnings-release dates (8-K item 2.02, SEC submissions), for
the investor-reaction event study (restraint design 2026-12-19 §5.4, §7.5)."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from .fetch import fetch_with_policy
from .loaders import load_entities

FIRMS = ["microsoft", "alphabet", "amazon", "meta"]
# Cloud equity-raise design 2026-12-20: the listed borrowing-funded clouds, for the equity-raise event study (no earnings).
DEBT_FIRMS = ["oracle", "coreweave", "nebius"]
INDEX = "^GSPC"
START = 1609459200  # 2021-01-01


def _closes(symbol: str) -> list[dict]:
    end = int(dt.datetime.now(dt.timezone.utc).timestamp())
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol.replace('^', '%5E')}?period1={START}&period2={end}&interval=1d"
    r = json.loads(fetch_with_policy(url))["chart"]["result"][0]
    adj = r["indicators"]["adjclose"][0]["adjclose"]
    return [{"date": dt.datetime.fromtimestamp(t, dt.timezone.utc).date().isoformat(), "adjclose": a}
            for t, a in zip(r["timestamp"], adj) if a is not None]


def _earnings_dates(cik: str, since: str = "2021-01-01") -> list[str]:
    """8-K item 2.02 filing dates since `since`, from the recent list and the older pages it points to."""
    top = json.loads(fetch_with_policy(f"https://data.sec.gov/submissions/CIK{int(cik):010d}.json"))["filings"]
    pages = [top["recent"]]
    for f in top.get("files", []):
        if f.get("filingTo", "9999") >= since:
            pages.append(json.loads(fetch_with_policy(f"https://data.sec.gov/submissions/{f['name']}")))
    return sorted({d for sub in pages for form, d, items in zip(sub["form"], sub["filingDate"], sub["items"])
                   if form == "8-K" and "2.02" in items and d >= since})


def fetch_prices(root: Path) -> None:
    out = root / "data" / "raw" / "prices"
    out.mkdir(parents=True, exist_ok=True)
    retrieved = dt.date.today().isoformat()
    ents = {e["id"]: e for e in load_entities(root / "config" / "entities.json")}
    for sym, name in [*((ents[f]["ticker"], f) for f in [*FIRMS, *DEBT_FIRMS]), (INDEX, "sp500")]:
        rows = _closes(sym)
        (out / f"{name}.json").write_text(json.dumps({"symbol": sym, "retrieved": retrieved, "source": "Yahoo Finance chart API",
                                                       "closes": rows}) + "\n")
        print(f"{name}: {len(rows)} closes {rows[0]['date']}..{rows[-1]['date']}")
    for f in FIRMS:
        dates = _earnings_dates(ents[f]["cik"])
        (out / f"{f}-earnings.json").write_text(json.dumps({"retrieved": retrieved, "source": "SEC submissions, 8-K item 2.02",
                                                             "dates": dates}) + "\n")
        print(f"{f}: {len(dates)} earnings releases")

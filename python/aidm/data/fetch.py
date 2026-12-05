"""`aidm data fetch-sec` and `fetch-fred` (ports of scripts/data/fetch-sec.ts, fetch-fred.ts, http.ts): raw downloads
into data/raw, at most 8 requests a second with retries, under a generic user agent (no personal details)."""
from __future__ import annotations

import datetime as dt
import json
import time
import urllib.error
import urllib.request
from pathlib import Path

from .loaders import fred_to_series, load_entities

SEC_USER_AGENT = "AI-Demand-Model research contact@example.com"
MIN_INTERVAL = 0.125  # <= 8 requests/second, under the SEC 10/s limit
RETRIES = 3
_next = 0.0


def fetch_with_policy(url: str) -> str:
    global _next
    last: Exception | None = None
    for attempt in range(RETRIES + 1):
        if attempt:
            time.sleep(0.5 * 2 ** (attempt - 1))
        now = time.monotonic()
        slot = max(now, _next)
        _next = slot + MIN_INTERVAL
        if slot > now:
            time.sleep(slot - now)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": SEC_USER_AGENT, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            last = RuntimeError(f"HTTP {e.code} for {url}")
            if e.code < 500 and e.code != 429:
                raise last from None
        except urllib.error.URLError as e:
            last = e
    raise last or RuntimeError(f"failed to fetch {url}")


def fetch_sec(root: Path) -> None:
    out = root / "data" / "raw" / "sec"
    out.mkdir(parents=True, exist_ok=True)
    for e in [e for e in load_entities(root / "config" / "entities.json") if e["xbrl"]]:
        if not e.get("cik") or not e.get("ticker"):
            raise ValueError(f"entity {e['id']} is xbrl but lacks cik/ticker")
        body = fetch_with_policy(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{e['cik']}.json")
        json.loads(body)  # validate
        f = out / f"{e['ticker']}_companyfacts.json"
        f.write_text(body, encoding="utf-8")
        print(f"{f}: {len(body.encode())} bytes")


def fetch_fred(root: Path) -> None:
    out = root / "data" / "raw" / "fred"
    out.mkdir(parents=True, exist_ok=True)
    cfg = json.loads((root / "config" / "fred-series.json").read_text())
    retrieved = dt.date.today().isoformat()
    manifest = {}
    for s in cfg:
        body = fetch_with_policy(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={s['id']}")
        series = fred_to_series(s["id"], body, {**s, "retrieved": retrieved})  # validate before writing
        if not series["points"]:
            raise ValueError(f"FRED {s['id']}: no observations")
        (out / f"{s['id']}.csv").write_text(body, encoding="utf-8")
        first, last = series["points"][0], series["points"][-1]
        manifest[s["id"]] = {"points": len(series["points"]), "first": first["date"], "last": last["date"]}
        print(f"{s['id']}: {len(series['points'])} points {first['date']}..{last['date']}")
    (out / "manifest.json").write_text(json.dumps({"retrieved": retrieved, "series": manifest}, indent=2) + "\n")

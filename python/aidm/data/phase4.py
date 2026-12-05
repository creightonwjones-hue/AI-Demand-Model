"""Phase 4 series derived from saved public snapshots (port of src/data/phase4-derive.ts and
scripts/data/derive-phase4.ts): data/raw/epoch, data/raw/openrouter, data/raw/ramp → data/manual/*.csv."""
from __future__ import annotations

import datetime as dt
import json
import math
import re
import urllib.request
from pathlib import Path

from ..jsonio import js_number
from .csvjs import parse_csv
from .jsutil import collate_key, js_round

COLUMNS = ["series_id", "name", "unit", "provider", "kind", "date", "value", "as_known_at", "source_url", "source_title",
           "retrieved", "status"]
ISO = re.compile(r"^\d{4}-\d\d-\d\d$")
OPENROUTER_LAB = {"openai": "openai", "anthropic": "anthropic", "google": "alphabet", "x-ai": "spacex", "mistralai": "mistral", "meta-llama": "meta"}
OPEN_WEIGHT_PROVIDERS = {"deepseek", "qwen", "meta-llama", "moonshotai", "z-ai"}
FRONTIER_PROVIDERS = {"openai", "anthropic", "google"}
RAMP_VENDOR = {"OpenAI": "openai", "Anthropic": "anthropic", "xAI": "spacex", "DeepSeek": "deepseek", "Mistral AI": "mistral"}
RAMP_LAG_DAYS = 45
ECI_URL = "https://epoch.ai/data/eci_scores.csv"
ECI_NOTE = "ECI computed by Epoch AI from public benchmark results (dated at model release)"


def js_num(s) -> float:
    """Number(s): trimmed; empty → 0; null → 0; not a number → NaN."""
    if s is None:
        return 0.0
    t = str(s).strip()
    if t == "":
        return 0.0
    try:
        return float(t)
    except ValueError:
        return math.nan


def epoch_lab(org: str | None) -> str | None:
    if org == "OpenAI":
        return "openai"
    if org == "Anthropic":
        return "anthropic"
    if org and re.search(r"Google|DeepMind", org):
        return "alphabet"
    return {"xAI": "spacex", "Meta AI": "meta", "Mistral AI": "mistral"}.get(org or "")


def blended(i: float, o: float) -> float:
    return js_round(((3 * i + o) / 4) * 1e4) / 1e4


def quarter_end(date: str) -> str:
    y, m = date[:4], int(date[5:7])
    return [f"{y}-03-31", f"{y}-06-30", f"{y}-09-30", f"{y}-12-31"][(m - 1) // 3]


def _add_days(iso: str, n: int) -> str:
    return (dt.date.fromisoformat(iso) + dt.timedelta(days=n)).isoformat()


def _month_end(iso: str) -> str:
    y, m = int(iso[:4]), int(iso[5:7])
    first_next = dt.date(y + (m // 12), m % 12 + 1, 1)
    return (first_next - dt.timedelta(days=1)).isoformat()


def dedupe(rows: list[dict]) -> list[dict]:
    """One point per (series, date): the largest value (the flagship when a lab releases several models that day)."""
    best: dict = {}
    for r in rows:
        k = f"{r['series_id']}|{r['date']}"
        if k not in best or r["value"] > best[k]["value"]:
            best[k] = r
    return sorted(best.values(), key=lambda r: (collate_key(r["series_id"]), collate_key(r["date"])))


def derive_quality(eci_csv: str, retrieved: str) -> tuple[list[dict], list[dict]]:
    models = []
    for r in parse_csv(eci_csv):
        m = {"model": r.get("Display name") or r.get("Model"), "eci": js_num(r.get("eci")), "date": r.get("date"),
             "org": r.get("Organization"), "country": r.get("Country (of organization)"), "open": r.get("Accessibility group") == "Open weights"}
        if math.isfinite(m["eci"]) and isinstance(m["date"], str) and ISO.match(m["date"]) and m["date"] <= retrieved:
            models.append(m)
    base = {"unit": "ECI (Epoch Capabilities Index)", "provider": "Epoch AI", "kind": "indicator", "source_url": ECI_URL,
            "retrieved": retrieved, "status": "secondary"}
    quality = []
    for m in models:
        lab = epoch_lab(m["org"])
        point = {"date": m["date"], "value": m["eci"], "as_known_at": m["date"], "source_title": f"{m['model']} ({m['org']}): {ECI_NOTE}"}
        if lab:
            quality.append({**base, **point, "series_id": f"lab-quality-{lab}", "name": f"Capability score of {lab}'s models (Epoch ECI)"})
        if m["open"]:
            quality.append({**base, **point, "series_id": "lab-quality-open", "name": "Capability score of open-weight models (Epoch ECI)"})
    gap = []
    for q in sorted({quarter_end(m["date"]) for m in models if quarter_end(m["date"]) <= retrieved}):
        def best(c: str) -> float:
            xs = [m["eci"] for m in models if m["country"] == c and m["date"] <= q]
            return max(xs) if xs else -math.inf
        us, cn = best("United States of America"), best("China")
        if not math.isfinite(us) or not math.isfinite(cn):
            continue
        gap.append({**base, "series_id": "policy-ai-gap", "name": "Best US model score minus best China model score (Epoch ECI)",
                    "date": q, "value": js_round((us - cn) * 100) / 100, "as_known_at": q,
                    "source_title": f"Best US {js_number(us)} vs best China {js_number(cn)} among models released by {q}: {ECI_NOTE}"})
    return dedupe(quality), gap


def parse_epoch_price(text: str) -> float | None:
    def pick(side: str):
        m = re.search(rf"\$([0-9.]+)\s*/\s*1?M {side}", text, re.I)
        return js_num(m[1]) if m else None
    i, o = pick("input"), pick("output")
    return blended(i, o) if i is not None and o is not None else None


def _listed(openrouter: dict) -> list[dict]:
    out = []
    for m in openrouter["data"]:
        if ":" in m["id"]:
            continue  # :batch, :free and other variants
        pr = m.get("pricing") or {}
        i, o = js_num(pr.get("prompt")) * 1e6, js_num(pr.get("completion")) * 1e6
        if not (i > 0) or not (o > 0):
            continue
        date = dt.datetime.fromtimestamp(m["created"], tz=dt.timezone.utc).date().isoformat()
        out.append({"id": m["id"], "provider": m["id"].split("/")[0], "date": date, "price": blended(i, o)})
    return out


def derive_prices(frontier_csv: str, openrouter: dict, retrieved: str) -> list[dict]:
    base = {"unit": "USD per million tokens (3 input : 1 output)", "kind": "indicator", "retrieved": retrieved, "status": "secondary"}
    rows = []
    for r in parse_csv(frontier_csv):
        lab, price, date = epoch_lab(r.get("Organization")), parse_epoch_price(r.get("API prices") or ""), r.get("Publication date")
        if not lab or price is None or not (isinstance(date, str) and ISO.match(date)):
            continue
        rows.append({**base, "provider": "Epoch AI and OpenRouter", "series_id": f"lab-price-{lab}", "name": f"List API price of {lab}'s models",
                     "date": date, "value": price, "as_known_at": date, "source_url": "https://epoch.ai/data/frontier_ai_models.csv",
                     "source_title": f"{r.get('Model')}: API price recorded by Epoch AI"})
    for m in _listed(openrouter):
        lab = OPENROUTER_LAB.get(m["provider"])
        if not lab:
            continue
        rows.append({**base, "provider": "Epoch AI and OpenRouter", "series_id": f"lab-price-{lab}", "name": f"List API price of {lab}'s models",
                     "date": m["date"], "value": m["price"], "as_known_at": m["date"], "source_url": "https://openrouter.ai/api/v1/models",
                     "source_title": f"{m['id']}: OpenRouter list price at retrieval, dated at listing"})
    return dedupe(rows)


def derive_compute_per_task(openrouter: dict, retrieved: str) -> list[dict]:
    rows = []
    for m in _listed(openrouter):
        cls = "frontier" if m["provider"] in FRONTIER_PROVIDERS else "open" if m["provider"] in OPEN_WEIGHT_PROVIDERS else None
        q = quarter_end(m["date"])
        if not cls or q > retrieved:
            continue
        rows.append({"series_id": f"compute-per-task-{cls}",
                     "name": f"Price per million tokens of the dearest {'open-weight' if cls == 'open' else 'frontier-lab'} model listed in the quarter",
                     "unit": "USD per million tokens (3 input : 1 output)", "provider": "OpenRouter", "kind": "indicator", "date": q,
                     "value": m["price"], "as_known_at": q, "source_url": "https://openrouter.ai/api/v1/models",
                     "source_title": f"{m['id']}: OpenRouter list price at retrieval; proxy for compute per task", "retrieved": retrieved, "status": "secondary"})
    return dedupe(rows)


def derive_vendor_share(ramp: dict, retrieved: str) -> list[dict]:
    rows = []
    for v in ramp["vendors"]:
        vid = RAMP_VENDOR.get(v.get("vendor"))
        rate = v.get("adoption_rate_pct")
        if not vid or not (isinstance(rate, (int, float)) and math.isfinite(rate)):
            continue
        date = _month_end(v["date_month"])
        known = sorted([_add_days(date, RAMP_LAG_DAYS), retrieved])[0]
        rows.append({"series_id": f"vendor-share-{vid}", "name": f"Share of US businesses paying {v['vendor']} (Ramp AI Index)", "unit": "%",
                     "provider": "Ramp", "kind": "indicator", "date": date, "value": js_round(rate * 1e4) / 1e4,
                     "as_known_at": date if known < date else known, "source_url": "https://ramp.com/data/ai-index",
                     "source_title": f"Ramp AI Index vendor adoption, {v['date_month'][:7]}", "retrieved": retrieved, "status": "primary-company"})
    return dedupe(rows)


def to_csv(rows: list[dict]) -> str:
    def cell(v) -> str:
        s = js_number(float(v)) if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v)
        return '"' + s.replace('"', '""') + '"' if re.search(r'[",\n]', s) else s
    return "\n".join([",".join(COLUMNS), *(",".join(cell(r[c]) for c in COLUMNS) for r in rows)]) + "\n"


def _get(url: str) -> str:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "AI-Demand-Model research"}), timeout=60) as r:
        return r.read().decode("utf-8")


def fetch_snapshots(raw: Path, retrieved: str) -> None:
    (raw / "epoch" / "eci_scores.csv").write_text(_get("https://epoch.ai/data/eci_scores.csv"))
    (raw / "epoch" / "frontier_ai_models.csv").write_text(_get("https://epoch.ai/data/frontier_ai_models.csv"))
    data = json.loads(_get("https://openrouter.ai/api/v1/models"))["data"]
    (raw / "openrouter" / "models.json").write_text(json.dumps({"retrieved": retrieved, "source": "https://openrouter.ai/api/v1/models",
        "data": [{"id": m["id"], "created": m["created"], "pricing": {"prompt": m["pricing"].get("prompt"), "completion": m["pricing"].get("completion")}} for m in data]},
        separators=(",", ":"), ensure_ascii=False))
    page = _get("https://ramp.com/data/ai-index").replace('\\"', '"')
    objs = []
    for o in re.findall(r'\{"date_month"[^{}]*\}', page):
        try:
            objs.append(json.loads(o))
        except json.JSONDecodeError:
            pass
    vendors = [o for o in objs if "vendor" in o]
    if not vendors:
        raise ValueError("ramp.com/data/ai-index: no vendor series found in the page (layout changed?)")
    (raw / "ramp" / "ai-index.json").write_text(json.dumps({"retrieved": retrieved, "source": "https://ramp.com/data/ai-index", "vendors": vendors},
                                                           separators=(",", ":"), ensure_ascii=False))


def derive_phase4(root: Path, fetch: bool = False) -> None:
    raw = root / "data" / "raw"
    if fetch:
        fetch_snapshots(raw, dt.date.today().isoformat())
    openrouter = json.loads((raw / "openrouter" / "models.json").read_text())
    ramp = json.loads((raw / "ramp" / "ai-index.json").read_text())
    retrieved = openrouter["retrieved"]
    quality, gap = derive_quality((raw / "epoch" / "eci_scores.csv").read_text(), retrieved)
    manual = root / "data" / "manual"
    (manual / "lab-quality.csv").write_text(to_csv(quality))
    (manual / "policy-drivers.csv").write_text(to_csv(gap))
    (manual / "lab-prices.csv").write_text(to_csv(derive_prices((raw / "epoch" / "frontier_ai_models.csv").read_text(), openrouter, retrieved)))
    (manual / "compute-per-task.csv").write_text(to_csv(derive_compute_per_task(openrouter, retrieved)))
    (manual / "ai-vendor-share.csv").write_text(to_csv(derive_vendor_share(ramp, ramp["retrieved"])))
    print(f"phase 4 series written (snapshots retrieved {retrieved})")

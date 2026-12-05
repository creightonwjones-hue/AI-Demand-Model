"""Quarter arithmetic (port of src/data/quarters.ts)."""
from __future__ import annotations

import re

from .jsutil import MS_DAY, date_ms, js_round, ms_date

_Q = re.compile(r"^(\d{4})Q([1-4])$")


def calendar_quarter_for(period_start: str, period_end: str) -> str:
    """Calendar quarter containing the midpoint of the period."""
    mid = ms_date((date_ms(period_start) + date_ms(period_end)) / 2)
    return f"{mid.year}Q{(mid.month - 1) // 3 + 1}"


def add_days(iso: str, n: int) -> str:
    return ms_date(date_ms(iso) + n * MS_DAY).date().isoformat()


def instant_quarter(instant: str) -> str:
    """The quarter of the ~3-month period ending on a balance-sheet instant."""
    return calendar_quarter_for(add_days(instant, -90), instant)


def weeks_between(period_start: str, period_end: str) -> int:
    """Whole weeks, end date inclusive."""
    days = (date_ms(period_end) - date_ms(period_start)) / MS_DAY + 1
    return int(js_round(days / 7))


def _parse(q: str) -> tuple[int, int]:
    m = _Q.match(q)
    if not m:
        raise ValueError(f"Invalid quarter key: {q}")
    return int(m[1]), int(m[2])


def add_quarters(q: str, n: int) -> str:
    y, k = _parse(q)
    idx = y * 4 + (k - 1) + n
    return f"{idx // 4}Q{idx % 4 + 1}"


def quarter_range(start: str, end: str) -> list[str]:
    a, b = _parse(start), _parse(end)
    count = b[0] * 4 + b[1] - (a[0] * 4 + a[1]) + 1
    return [add_quarters(start, i) for i in range(max(count, 0))]

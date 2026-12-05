"""JavaScript behaviours the TypeScript pipeline relied on, reproduced so outputs stay byte-identical."""
from __future__ import annotations

import datetime as dt
import math
import re

_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)
MS_DAY = 86_400_000


def js_round(x: float) -> float:
    """Math.round: halves round up (towards +∞), unlike Python's round (halves to even)."""
    return math.floor(x + 0.5)


def date_ms(iso: str) -> int:
    m = _DATE.match(iso)
    if not m:
        raise ValueError(f"Invalid date (expected YYYY-MM-DD): {iso}")
    d = dt.datetime(int(m[1]), int(m[2]), int(m[3]), tzinfo=dt.timezone.utc)
    return int((d - _EPOCH).total_seconds() * 1000)


def ms_date(ms: float) -> dt.datetime:
    return _EPOCH + dt.timedelta(milliseconds=ms)


# localeCompare (ICU root collation) for the strings the pipeline sorts: punctuation and symbols before digits before
# letters; letters compare case-insensitively first, then lowercase before uppercase.
_PUNCT = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$"


def _primary(c: str) -> tuple[int, int]:
    if c in _PUNCT:
        return (0, _PUNCT.index(c))
    if c.isdigit():
        return (1, ord(c))
    if c.isalpha():
        return (2, ord(c.lower()))
    return (3, ord(c))


def collate_key(s: str) -> tuple:
    return (tuple(_primary(c) for c in s), tuple(c.isupper() for c in s))

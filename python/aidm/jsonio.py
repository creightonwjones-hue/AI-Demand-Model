"""JSON written exactly as the TypeScript wrote it (JSON.stringify), so moving a writer to Python changes no file.

- numbers: ECMAScript Number::toString (integral floats without ".0", exponent below 1e-6 and from 1e21);
- NaN and ±Infinity → null (JSON.stringify), never Python's invalid NaN;
- ascii=True escapes every non-ASCII UTF-16 code unit as lowercase \\uXXXX (scripts/engine/json.ts for config files);
  ascii=False leaves them raw (data/build files);
- indent like JSON.stringify(obj, null, indent): ": " after keys, empty containers as {} and [].
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any


def js_number(x: float) -> str:
    """A number as JavaScript prints it (String(x) / JSON.stringify)."""
    return _js_number(x)


def _js_number(x: float) -> str:
    if not math.isfinite(x):
        return "null"
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    r = repr(abs(x))  # shortest round-trip digits, as ECMAScript uses
    mant, _, exp = r.partition("e")
    e = int(exp) if exp else 0
    whole, _, frac = mant.partition(".")
    digits = (whole + frac).lstrip("0")
    point = len(whole) + e  # position of the decimal point relative to the digit string with leading zeros
    lead = len(whole + frac) - len((whole + frac).lstrip("0"))
    n = point - lead  # value = 0.d1d2... × 10^n
    digits = digits.rstrip("0") or "0"
    k = len(digits)
    if k <= n <= 21:
        s = digits + "0" * (n - k)
    elif 0 < n <= 21:
        s = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        s = "0." + "0" * (-n) + digits
    else:
        e2 = n - 1
        es = ("+" if e2 >= 0 else "-") + str(abs(e2))
        s = (digits if k == 1 else digits[0] + "." + digits[1:]) + "e" + es
    return sign + s


def _js_string(s: str, ascii_only: bool) -> str:
    out = json.dumps(s, ensure_ascii=False)
    if ascii_only:
        out = "".join(c if ord(c) < 0x80 else "".join(f"\\u{u:04x}" for u in _utf16(c)) for c in out)
    return out


def _utf16(c: str) -> list[int]:
    b = c.encode("utf-16-be")
    return [int.from_bytes(b[i:i + 2], "big") for i in range(0, len(b), 2)]


def dumps_js(obj: Any, indent: int | None = None, ascii_only: bool = False) -> str:
    """JSON.stringify(obj, null, indent); see the module docstring."""
    pad = " " * indent if indent else ""

    def enc(v: Any, level: int) -> str:
        if v is None:
            return "null"
        if v is True:
            return "true"
        if v is False:
            return "false"
        if isinstance(v, int):
            return str(v)
        if isinstance(v, float):
            return _js_number(v)
        if isinstance(v, str):
            return _js_string(v, ascii_only)
        if isinstance(v, dict):
            if not v:
                return "{}"
            items = [_js_string(str(k), ascii_only) + (": " if pad else ":") + enc(x, level + 1) for k, x in v.items()]
            return _wrap("{", "}", items, level)
        if isinstance(v, (list, tuple)):
            if not v:
                return "[]"
            return _wrap("[", "]", [enc(x, level + 1) for x in v], level)
        raise TypeError(f"dumps_js: cannot encode {type(v).__name__}")

    def _wrap(o: str, c: str, items: list[str], level: int) -> str:
        if not pad:
            return o + ",".join(items) + c
        inner = "\n" + pad * (level + 1)
        return o + inner + ("," + inner).join(items) + "\n" + pad * level + c

    return enc(obj, 0)


def write_json(path: str | Path, obj: Any, indent: int | None = None, ascii_only: bool = False) -> None:
    """dumps_js(...) plus a trailing newline, as the TypeScript writers did."""
    Path(path).write_text(dumps_js(obj, indent, ascii_only) + "\n", encoding="utf-8")

"""The TypeScript pipeline's CSV parser (src/data/csv.ts), reproduced exactly: RFC 4180 quoting, LF or CRLF, BOM
stripped, blank lines skipped, header names trimmed, every row the header's length."""
from __future__ import annotations


def parse_csv(text: str) -> list[dict[str, str]]:
    rows: list[list[str]] = []
    row: list[str] = []
    field = ""
    in_quotes = False
    src = text[1:] if text.startswith("﻿") else text
    i, n = 0, len(src)

    def end_row() -> None:
        nonlocal row, field
        row.append(field)
        field = ""
        if not (len(row) == 1 and row[0] == ""):
            rows.append(row)
        row = []

    while i < n:
        c = src[i]
        if in_quotes:
            if c == '"':
                if i + 1 < n and src[i + 1] == '"':
                    field += '"'; i += 2; continue
                in_quotes = False; i += 1; continue
            field += c; i += 1; continue
        if c == '"':
            if field != "":
                raise ValueError(f"CSV: unexpected quote inside an unquoted field (row {len(rows) + 1})")
            in_quotes = True; i += 1; continue
        if c == ",":
            row.append(field); field = ""; i += 1; continue
        if c == "\r" and i + 1 < n and src[i + 1] == "\n":
            end_row(); i += 2; continue
        if c == "\n":
            end_row(); i += 1; continue
        field += c; i += 1
    if in_quotes:
        raise ValueError("CSV: unterminated quote")
    if field != "" or row:
        end_row()
    if not rows:
        return []
    header = [h.strip() for h in rows[0]]
    out = []
    for idx, r in enumerate(rows[1:]):
        if len(r) != len(header):
            raise ValueError(f"CSV: row {idx + 2} has {len(r)} fields, header has {len(header)}")
        out.append(dict(zip(header, r)))
    return out

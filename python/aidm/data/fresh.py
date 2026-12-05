"""`aidm data check-fresh`: fails when data/build on disk differs from the committed data/build (git HEAD), ignoring
manifest.json's builtAt (port of scripts/data/check-build-fresh.ts). Comparison is of parsed JSON in key order."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from ..jsonio import dumps_js

DIR = "data/build"


def normalize_build_file(name: str, text: str):
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return text
    if name == "manifest.json" and isinstance(data, dict):
        data = {k: v for k, v in data.items() if k != "builtAt"}
    return data


def stale_build_files(committed: dict[str, str], rebuilt: dict[str, str]) -> list[str]:
    out = []
    for n in sorted({*committed, *rebuilt}):
        a, b = committed.get(n), rebuilt.get(n)
        if a is None or b is None or dumps_js(normalize_build_file(n, a)) != dumps_js(normalize_build_file(n, b)):
            out.append(n)
    return out


def check_fresh(root: Path) -> int:
    git = lambda *a: subprocess.run(["git", *a], cwd=root, check=True, capture_output=True, text=True).stdout
    names = [p for p in git("ls-tree", "--name-only", "HEAD", f"{DIR}/").split("\n") if p]
    committed = {p[len(DIR) + 1:]: git("show", f"HEAD:{p}") for p in names}
    rebuilt = {p.name: p.read_text(encoding="utf-8") for p in (root / DIR).iterdir() if p.is_file()}
    stale = stale_build_files(committed, rebuilt)
    if stale:
        print(f"data/build is stale: {', '.join(stale)} differ from the committed files.")
        print("Run `npm run data:build` and commit data/build/.")
        return 1
    print("data/build matches the committed files (ignoring manifest builtAt).")
    return 0

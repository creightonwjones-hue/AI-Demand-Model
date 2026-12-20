"""The TypeScript engine on request (Step P design §4.2).

One long-running `npx tsx scripts/engine/serve.ts` process; requests and replies are JSON lines. The engine is
deterministic, so a reply depends only on the request.
"""
from __future__ import annotations

import itertools
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]


class EngineError(RuntimeError):
    """The engine refused or failed a request; `op` names the request."""

    def __init__(self, op: str, message: str):
        super().__init__(f"engine {op}: {message}")
        self.op = op
        self.message = message


class Engine:
    """Use as a context manager: `with Engine() as e: e.backtest_paths(...)`."""

    def __init__(self) -> None:
        self._proc: subprocess.Popen[str] | None = None
        self._ids = itertools.count(1)

    def __enter__(self) -> "Engine":
        self._start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _start(self) -> None:
        npx = shutil.which("npx")
        if npx is None:
            raise EngineError("start", "npx not found: install Node.js 22 or newer")
        # An argument list, never a shell string, so a repository path with spaces works.
        self._proc = subprocess.Popen([npx, "tsx", str(ROOT / "scripts" / "engine" / "serve.ts")], cwd=ROOT,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
        self._read(0, "start")

    def close(self) -> None:
        if self._proc and self._proc.poll() is None:
            self._proc.stdin.close()  # type: ignore[union-attr]
            self._proc.wait(timeout=30)
        self._proc = None

    def _read(self, want: int, op: str) -> Any:
        assert self._proc and self._proc.stdout
        while True:
            line = self._proc.stdout.readline()
            if line == "":
                self._proc = None
                raise EngineError(op, "the engine process stopped (see its messages above)")
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue  # not a reply (the engine sends its own messages to stderr; this is a safeguard)
            if not isinstance(msg, dict) or msg.get("id") != want:
                continue
            if not msg.get("ok"):
                raise EngineError(op, str(msg.get("error")))
            return msg.get("result")

    def request(self, op: str, **payload: Any) -> Any:
        if self._proc is None or self._proc.poll() is not None:
            self._start()
        rid = next(self._ids)
        assert self._proc and self._proc.stdin
        self._proc.stdin.write(json.dumps({"id": rid, "op": op, **payload}) + "\n")
        self._proc.stdin.flush()
        return self._read(rid, op)

    def bust_path(self, as_of: str, start: str, params_override: dict[str, float] | None = None,
                  episode_quarters: int | None = None, theories: dict | None = None) -> dict:
        """The four hyperscalers' combined capex over 16 quarters with every warning sign at bust level for the first
        `episode_quarters` (default BUST_EPISODE_QUARTERS), then following the model (restraint §6), under `theories`
        (default: the shipped config/theories.json as the engine read it at start)."""
        from .calibrate.busts import BUST_EPISODE_QUARTERS
        return self.request("bust_path", asOf=as_of, start=start, params_override=params_override,
                            episode_quarters=episode_quarters or BUST_EPISODE_QUARTERS, theories=theories)

    def backtest_paths(self, origins: list[str], theories: dict | None = None,
                       params_override: dict[str, float] | None = None) -> list[dict]:
        """Per origin: history and model forecasts per target (src/engine/backtest-paths.ts OriginPaths)."""
        return self.request("backtest_paths", origins=origins, theories=theories, params_override=params_override)

"""Command line: `aidm <command>` (called by the npm scripts through scripts/py.mjs)."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _test(args: argparse.Namespace) -> int:
    import pytest
    return pytest.main(["-q", str(ROOT / "python" / "tests"), *args.rest])


def _backtest(args: argparse.Namespace) -> int:
    from .backtest.run import run_backtest
    from .engine import Engine
    with Engine() as e:
        run_backtest(e)
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="aidm", description="AI demand model: data and statistics")
    sub = p.add_subparsers(dest="command", required=True)
    t = sub.add_parser("test", help="run the Python tests")
    t.add_argument("rest", nargs=argparse.REMAINDER)
    t.set_defaults(fn=_test)
    sub.add_parser("backtest", help="rolling backtest → data/build/backtest.json, backtest-rules.json").set_defaults(fn=_backtest)
    args = p.parse_args(argv)
    return int(args.fn(args) or 0)


if __name__ == "__main__":
    sys.exit(main())

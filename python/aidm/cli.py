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


def _ablate(args: argparse.Namespace) -> int:
    from .calibrate.run import run_ablate
    from .engine import Engine
    with Engine() as e:
        run_ablate(e)
    return 0


def _calibrate(args: argparse.Namespace) -> int:
    from .calibrate.run import run_calibrate
    from .engine import Engine
    with Engine() as e:
        run_calibrate(e)
    return 0


def _estimates(args: argparse.Namespace) -> int:
    from .engine import Engine
    from .estimates.build import build_estimates
    with Engine() as e:
        build_estimates(e)
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="aidm", description="AI demand model: data and statistics")
    sub = p.add_subparsers(dest="command", required=True)
    t = sub.add_parser("test", help="run the Python tests")
    t.add_argument("rest", nargs=argparse.REMAINDER)
    t.set_defaults(fn=_test)
    sub.add_parser("estimates", help="the engine's precomputed estimates → data/build/estimates.json").set_defaults(fn=_estimates)
    sub.add_parser("ablate", help="calibration, theory ablation and gate → config/, data/build/ablation.json").set_defaults(fn=_ablate)
    sub.add_parser("calibrate", help="grid calibration of a few behavioural params (rules mode)").set_defaults(fn=_calibrate)
    sub.add_parser("backtest", help="rolling backtest → data/build/backtest.json, backtest-rules.json").set_defaults(fn=_backtest)
    args = p.parse_args(argv)
    return int(args.fn(args) or 0)


if __name__ == "__main__":
    sys.exit(main())

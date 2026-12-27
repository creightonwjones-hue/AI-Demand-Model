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


def _refit(args: argparse.Namespace) -> int:
    from .calibrate.run import apply_refit, run_refit
    from .engine import Engine
    if args.apply:
        apply_refit()
        return 0
    with Engine() as e:
        run_refit(e)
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
    # The engine checks estimates.json when it starts, but the ops that gather estimation inputs never read it: move the
    # old file aside so an out-of-date one cannot block its own rebuild, and put it back if the build fails.
    est = ROOT / "data" / "build" / "estimates.json"
    old = est.with_name("estimates.json.old")
    if est.exists():
        est.replace(old)
    try:
        with Engine() as e:
            build_estimates(e)
    except BaseException:
        if old.exists() and not est.exists():
            old.replace(est)
        raise
    old.unlink(missing_ok=True)
    return 0


def _abc(args: argparse.Namespace) -> int:
    from .calibrate.abc_run import run_abc_cli
    run_abc_cli(args.workers)
    return 0


def _data(args: argparse.Namespace) -> int:
    if args.what == "build":
        from .data.build import build_all
        build_all(ROOT)
        return _estimates(args)
    if args.what == "check-fresh":
        from .data.fresh import check_fresh
        return check_fresh(ROOT)
    if args.what == "fetch-sec":
        from .data.fetch import fetch_sec
        fetch_sec(ROOT)
    elif args.what == "fetch-fred":
        from .data.fetch import fetch_fred
        fetch_fred(ROOT, args.only.split(",") if args.only else None)
    elif args.what == "fetch-prices":
        from .data.prices import fetch_prices
        fetch_prices(ROOT)
    elif args.what == "fetch-segments":
        from .data.segments import fetch_segments
        fetch_segments(ROOT)
    elif args.what == "derive-phase4":
        from .data.phase4 import derive_phase4
        derive_phase4(ROOT, fetch=args.fetch)
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="aidm", description="AI demand model: data and statistics")
    sub = p.add_subparsers(dest="command", required=True)
    t = sub.add_parser("test", help="run the Python tests")
    t.add_argument("rest", nargs=argparse.REMAINDER)
    t.set_defaults(fn=_test)
    d = sub.add_parser("data", help="the data pipeline")
    d.add_argument("what", choices=["build", "check-fresh", "fetch-sec", "fetch-fred", "fetch-segments", "fetch-prices", "derive-phase4"])
    d.add_argument("--only", help="fetch-fred: comma-separated series ids to fetch (others kept as they are)")
    d.add_argument("--fetch", action="store_true", help="derive-phase4: refresh the snapshots first")
    d.set_defaults(fn=_data)
    a = sub.add_parser("abc", help="Bayesian calibration of the decision settings → config/engine-param-posterior.json")
    a.add_argument("--workers", type=int, default=4, help="engine processes run in parallel (default 4)")
    a.set_defaults(fn=_abc)
    sub.add_parser("estimates", help="the engine's precomputed estimates → data/build/estimates.json").set_defaults(fn=_estimates)
    refit = sub.add_parser("refit", help="refit the decision settings, theory switches unchanged → config/refit-candidate.json")
    refit.add_argument("--apply", action="store_true", help="put the last refit's proposal into config/engine-params.json")
    refit.set_defaults(fn=_refit)
    sub.add_parser("ablate", help="calibration, theory ablation and gate → config/, data/build/ablation.json").set_defaults(fn=_ablate)
    sub.add_parser("calibrate", help="grid calibration of a few behavioural params (rules mode)").set_defaults(fn=_calibrate)
    sub.add_parser("backtest", help="rolling backtest → data/build/backtest.json, backtest-rules.json").set_defaults(fn=_backtest)
    args = p.parse_args(argv)
    return int(args.fn(args) or 0)


if __name__ == "__main__":
    sys.exit(main())

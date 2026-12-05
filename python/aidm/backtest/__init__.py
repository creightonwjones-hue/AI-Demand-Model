"""Rolling backtest benchmarks, scoring and report (Step P port of src/engine/backtest.ts and calibrate.ts).

The engine supplies each origin's history and model forecasts (aidm.engine.Engine.backtest_paths); this package adds
the naive, drift and exponential-smoothing benchmarks and the error scores. Port first: same algorithms as the
TypeScript; library upgrades come later (design §6).
"""

"""Rolling backtest benchmarks, scoring and report (Step P port of src/engine/backtest.ts and calibrate.ts).

The engine supplies each origin's history and model forecasts (aidm.engine.Engine.backtest_paths); this package adds
the naive, drift, Holt (grid-searched, as the TypeScript), damped-ETS and ARIMA benchmarks (statsmodels; upgrade 1,
design §6) and the error scores.
"""

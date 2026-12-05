"""AI demand model — data pipeline and statistics (Step P, design docs/superpowers/specs/2026-12-05-python-statistics-design.md).

The quarter-by-quarter simulation and the canvas stay in TypeScript; Python owns the data build, estimates, forecast
benchmarks, backtest scoring, ablation, gate and calibration, and drives the engine through aidm.engine.
"""

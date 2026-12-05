"""Which estimates are precomputed (Step P design §4.3). The pipeline's own keys come from the engine
(pipeline_keys: the baseline run and every backtest origin); the extra keys below are the (as-of date, start) pairs and
as-of dates the Vitest tests use. A run outside these stops with "estimate missing", naming the key."""
from __future__ import annotations

COMBOS = ["000", "001", "010", "011", "100", "101", "110", "111"]  # publicInterest, publicChoice, pathDependence on/off

# (asOf, start) pairs for the export-policy fit beyond the pipeline's, each with the test that needs it.
EXTRA_GOVERNMENT: list[tuple[str, str]] = [
    ("2025-06-30", "2025Q3"),  # tests/engine/review-fixes.test.ts I1 (CoreWeave does not default in 2025Q3 games mode)
    ("2024-03-31", "2024Q2"),  # tests/engine/review-fixes.test.ts I6 (games-mode run from a 2024 origin under 200 ms)
]
# As-of dates for condition estimates beyond the latest build date, each with the test that needs it.
EXTRA_CONDITIONS: list[str] = [
    # tests/engine/conditions.test.ts, run.test.ts, demand.test.ts, clouds-chips.test.ts, supply-path.test.ts,
    # review-fixes.test.ts and app tests build conditions at these as-of dates on the real build
    "2022-06-30", "2023-03-31", "2023-05-15", "2024-01-01", "2024-03-31", "2024-06-30", "2024-12-31", "2025-06-30",
    "2025-08-01", "2025-12-31", "2026-01-01", "2026-03-30", "2026-08-14", "2026-10-01", "2026-11-13", "2026-11-21",
    "2026-11-26", "2026-11-27",
]

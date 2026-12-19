# Step P Task 1: JSON written by Python must be formatted exactly as the TypeScript wrote it.
import json
import pathlib

from aidm.jsonio import dumps_js

ROOT = pathlib.Path(__file__).resolve().parents[2]


def test_numbers_like_javascript():
    assert dumps_js([118791.0, 0.000001, 1e-7, 1e21, 0.1 + 0.2, -0.0, 5, 1.5e300, 123456789012345680000.0]) == \
        '[118791,0.000001,1e-7,1e+21,0.30000000000000004,0,5,1.5e+300,123456789012345680000]'


def test_non_finite_is_null():  # Review Focus 2
    assert dumps_js({"a": float("nan"), "b": float("inf"), "c": float("-inf")}) == '{"a":null,"b":null,"c":null}'


def test_strings_and_nesting_like_javascript():
    assert dumps_js({"é": ["a\"b", None, True], "x": {}}, indent=2, ascii_only=True) == '{\n  "\\u00e9": [\n    "a\\"b",\n    null,\n    true\n  ],\n  "x": {}\n}'


def test_committed_configs_round_trip_byte_identical():
    for f in ["config/engine-params.json", "config/engine-params-reference.json", "config/theories.json", "config/power-regions.json"]:  # conditions.json is hand-laid-out; no program writes it
        text = (ROOT / f).read_text()
        assert dumps_js(json.loads(text), indent=2, ascii_only=True) + "\n" == text, f


def test_committed_build_files_round_trip_byte_identical():
    for f in ["data/build/sites.json", "data/build/deals.json", "data/build/series.json"]:
        text = (ROOT / f).read_text()
        assert dumps_js(json.loads(text)) + "\n" == text, f

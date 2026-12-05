# Step P Task 2: the bridge to the TypeScript engine.
import pytest

from aidm.engine import EngineError
from conftest import load_theories


def test_ping_and_paths(engine):
    assert engine.request("ping") == {"pong": True}
    paths = engine.backtest_paths(["2025Q1"], theories=load_theories())
    nv = paths[0]["targets"]["nvidiaRevenue"]
    assert paths[0]["origin"] == "2025Q1" and len(nv["hist"]) > 0 and nv["steps"][0]["horizon"] == 1


def test_engine_error_names_request_and_recovers(engine):  # Review Focus 1
    with pytest.raises(EngineError, match="unknown param: nope") as e:
        engine.backtest_paths(["2025Q1"], theories=load_theories(), params_override={"nope": 1})
    assert e.value.op == "backtest_paths"
    assert engine.request("ping") == {"pong": True}


def test_stdout_noise_from_the_engine_does_not_break_replies(engine):  # Review Focus 1
    assert engine.request("ping", noise=True) == {"pong": True}

import json
import pathlib

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]


def load_theories() -> dict:
    return json.loads((ROOT / "config" / "theories.json").read_text())


@pytest.fixture(scope="session")
def engine():
    from aidm.engine import Engine
    with Engine() as e:
        yield e

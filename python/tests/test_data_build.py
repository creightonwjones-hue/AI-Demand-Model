# Step P Task 7: the Python pipeline rebuilds data/build and the derived phase 4 CSVs byte-for-byte from the
# committed inputs (manifest builtAt aside; estimates.json is written by `aidm estimates`, tested separately).
import contextlib
import io
import json
import shutil

from aidm.data.build import build_all
from aidm.data.phase4 import derive_phase4
from conftest import ROOT


def _copy_inputs(tmp):
    for d in ["config", "data/raw", "data/manual", "data/deals"]:
        shutil.copytree(ROOT / d, tmp / d)


def test_build_byte_identical(tmp_path):
    _copy_inputs(tmp_path)
    with contextlib.redirect_stdout(io.StringIO()):
        build_all(tmp_path)
    for f in sorted((tmp_path / "data" / "build").iterdir()):
        committed = (ROOT / "data" / "build" / f.name).read_text()
        if f.name == "manifest.json":
            a, b = json.loads(committed), json.loads(f.read_text())
            a.pop("builtAt"); b.pop("builtAt")
            assert a == b and list(a) == list(b)
        else:
            assert f.read_text() == committed, f.name


def test_phase4_csvs_byte_identical(tmp_path):
    _copy_inputs(tmp_path)
    with contextlib.redirect_stdout(io.StringIO()):
        derive_phase4(tmp_path)
    for name in ["lab-quality", "policy-drivers", "lab-prices", "compute-per-task", "ai-vendor-share"]:
        assert (tmp_path / "data" / "manual" / f"{name}.csv").read_bytes() == (ROOT / "data" / "manual" / f"{name}.csv").read_bytes(), name

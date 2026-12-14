"""Read-only routes for the Hermes Grid page, mounted at /api/plugins/hermes-grid/.

Plain ``def`` handlers on purpose: they read sqlite and run git, so they must stay off the
gateway's event loop (a ``def`` route runs in a worker thread).
"""
import importlib.util
import sys
import time
from pathlib import Path

from fastapi import APIRouter
from hermes_constants import get_default_hermes_root

_NAME = "_hermes_grid_data"   # private name: independent of what the agent loader calls this plugin


def _data():
    module = sys.modules.get(_NAME)
    if module is None:
        spec = importlib.util.spec_from_file_location(_NAME, Path(__file__).resolve().parents[1] / "grid_data.py")
        if spec is None or spec.loader is None:
            raise ImportError("cannot load grid_data.py")
        module = importlib.util.module_from_spec(spec)
        sys.modules[_NAME] = module
        spec.loader.exec_module(module)
    # the boards live under the root home whichever profile the request is for
    module.set_home(get_default_hermes_root())
    return module


router = APIRouter()


@router.get("/state")
def state():
    return _data().current_state()


@router.get("/trees")
def trees():
    return _data().read_trees(time.time())


@router.get("/replay")
def replay(hours: float = 24.0):
    return _data().read_replay(min(168.0, max(1.0, hours)))

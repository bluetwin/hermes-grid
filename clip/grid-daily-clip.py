#!/usr/bin/env python3
"""Daily grid timelapse for a no-agent Hermes cron job (installed copy: ~/.hermes/scripts/grid-daily-clip.py).

Renders the last 24 hours of the grid as a 20-second video and prints one caption line plus a MEDIA: line; Hermes
attaches the file named there to the delivery. No LLM. Read-only: it only loads the grid page served on this machine.
The clip goes in Hermes' video cache because cron delivery only attaches files from its cache folders.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HOME = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
_HERE = Path(__file__).resolve().parent
# the checkout that holds clip/render.mjs: beside this file, or named in HERMES_GRID_REPO when this file was copied elsewhere
REPO = Path(os.environ.get("HERMES_GRID_REPO") or os.environ.get("HERMES_CITY")
            or (_HERE.parent if (_HERE / "render.mjs").exists() else Path.home() / "hermes-grid"))
NODE = os.environ.get("NODE") or shutil.which("node") or "/opt/homebrew/bin/node"
OUT_DIR = HOME / "cache" / "videos"
KEEP_DAYS = 7


def render(out: Path, gl: str) -> str | None:
    """Run the renderer; return None on success or a one-line reason."""
    try:
        r = subprocess.run([NODE, str(REPO / "clip" / "render.mjs"), "--hours", "24", "--seconds", "20", "--gl", gl, "--out", str(out)],
                           capture_output=True, text=True, timeout=900)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return type(exc).__name__
    if r.returncode == 0 and out.exists() and out.stat().st_size > 100_000:
        return None
    lines = [l for l in r.stderr.splitlines() if l.startswith("[clip]")]
    return lines[-1][7:] if lines else f"exit {r.returncode}"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    now = time.time()
    for old in OUT_DIR.glob("grid-*.mp4"):
        if now - old.stat().st_mtime > KEEP_DAYS * 86400:
            old.unlink(missing_ok=True)
    out = OUT_DIR / f"grid-{time.strftime('%Y-%m-%d')}.mp4"
    why = render(out, "metal")
    if why:                                   # no GPU in this context: fall back to software rendering (slower, same result)
        why = render(out, "swiftshader")
    if why:
        print(f"Grid timelapse: could not render today's clip ({why}).")
        return 1
    print("Hermes Grid: the last 24 hours in 20 seconds.")
    print(f"MEDIA:{out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

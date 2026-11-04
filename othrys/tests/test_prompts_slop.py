"""Targeted verification for Stop-Slop compliance across prompts and documentation."""

from __future__ import annotations

import subprocess
from pathlib import Path


def test_prompts_and_docs_are_stop_slop_clean() -> None:
    root = Path(__file__).resolve().parents[2]
    script = root / "scripts" / "check-prompt-slop.sh"
    result = subprocess.run(
        ["bash", str(script)],
        cwd=str(root),
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, f"Stop-slop check failed:\n{result.stdout}\n{result.stderr}"
    assert "PASS: stop-slop audit passed" in result.stdout or "NOT RUN:" in result.stdout

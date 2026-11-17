"""Network reach for a dispatched Titan worker.

A Titan that dispatches another Titan has to reach the model provider, so the
sandbox it runs in needs network access. Every other boundary stays in force,
and the default keeps denying the network.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from othrys.sandbox import _seatbelt_profile, run_isolated, safe_env


def test_the_default_profile_denies_the_network(tmp_path: Path) -> None:
    profile = _seatbelt_profile(tmp_path, (Path(sys.executable),))

    assert "(deny network*)" in profile
    assert "(allow network*)" not in profile


def test_a_dispatched_worker_profile_allows_the_network(tmp_path: Path) -> None:
    profile = _seatbelt_profile(tmp_path, (Path(sys.executable),), None, allow_network=True)

    assert "(allow network*)" in profile
    assert "(deny network*)" not in profile
    # The rest of the boundary is unchanged.
    assert "(deny default)" in profile
    assert "(allow file-write*" in profile


def test_safe_env_keeps_the_proxy_settings_a_provider_needs() -> None:
    cleaned = safe_env(
        {
            "PATH": "/bin",
            "HTTPS_PROXY": "http://proxy.internal:3128",
            "HTTP_PROXY": "http://proxy.internal:3128",
            "NO_PROXY": "localhost",
            "OPENAI_API_KEY": "secret",
        }
    )

    assert cleaned["HTTPS_PROXY"] == "http://proxy.internal:3128"
    assert cleaned["HTTP_PROXY"] == "http://proxy.internal:3128"
    assert cleaned["NO_PROXY"] == "localhost"
    assert "OPENAI_API_KEY" not in cleaned


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS Seatbelt isolation only")
def test_a_dispatched_worker_can_still_not_write_outside_its_root(tmp_path: Path) -> None:
    """Allowing the network must not relax the filesystem boundary."""
    workdir = tmp_path / "work"
    outside = tmp_path / "outside"
    workdir.mkdir()
    outside.mkdir()

    result = run_isolated(
        ["/bin/sh", "-c", f"echo bad > {outside / 'denied.txt'}"],
        workdir=workdir,
        timeout=10,
        write_paths=[workdir],
        allow_network=True,
    )

    assert result.returncode != 0
    assert not (outside / "denied.txt").exists()

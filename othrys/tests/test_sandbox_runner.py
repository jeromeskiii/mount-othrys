from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from othrys import sandbox_runner


def test_restricted_worker_launch_keeps_scope_and_explicit_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workdir = tmp_path / "workspace"
    workdir.mkdir()
    captured: dict[str, object] = {}

    def fake_run_isolated(argv: tuple[str, ...], **kwargs: object) -> subprocess.CompletedProcess[str]:
        captured["argv"] = argv
        captured.update(kwargs)
        return subprocess.CompletedProcess(argv, 0, "ok", "")

    monkeypatch.setattr(sandbox_runner, "run_isolated", fake_run_isolated)
    monkeypatch.setenv("OTHRYS_CONTEXT", "worker-context")
    monkeypatch.setenv("MOUNT_TEST_MARKER", "do-not-forward")
    monkeypatch.setattr("sys.argv", [
        "sandbox_runner",
        "--workdir", str(workdir),
        "--timeout", "15",
        "--restrict-write-paths",
        "--write-path", ".sisyphus",
        "--allow-network",
        "--pass-env", "OTHRYS_CONTEXT",
        "--", "python3", "-m", "talos",
    ])

    assert sandbox_runner.main() == 0

    assert captured["argv"] == ("python3", "-m", "talos")
    assert captured["write_paths"] == (workdir / ".sisyphus",)
    assert captured["allow_network"] is True
    child_env = captured["env"]
    assert isinstance(child_env, dict)
    assert child_env["OTHRYS_CONTEXT"] == "worker-context"
    assert "MOUNT_TEST_MARKER" not in child_env


def test_restricted_worker_launch_rejects_path_escape(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workdir = tmp_path / "workspace"
    workdir.mkdir()
    monkeypatch.setattr(sandbox_runner, "run_isolated", lambda *_args, **_kwargs: pytest.fail("must not run"))
    monkeypatch.setattr("sys.argv", [
        "sandbox_runner",
        "--workdir", str(workdir),
        "--timeout", "15",
        "--restrict-write-paths",
        "--write-path", "../outside",
        "--", "python3", "-m", "talos",
    ])

    assert sandbox_runner.main() == 2

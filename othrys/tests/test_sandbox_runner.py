from __future__ import annotations

import shutil
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from othrys import sandbox_runner
from othrys.sandbox import SANDBOX_ACTIVE_ENV_VAR, run_isolated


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


def test_restricted_worker_launch_preserves_sandbox_active_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, object] = {}

    def fake_run_isolated(argv: tuple[str, ...], **kwargs: object) -> subprocess.CompletedProcess[str]:
        captured.update(kwargs)
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(sandbox_runner, "run_isolated", fake_run_isolated)
    monkeypatch.setenv(SANDBOX_ACTIVE_ENV_VAR, "1")
    monkeypatch.setattr("sys.argv", [
        "sandbox_runner",
        "--workdir", str(tmp_path),
        "--timeout", "15",
        "--", "python3", "-m", "talos",
    ])

    assert sandbox_runner.main() == 0
    child_env = captured["env"]
    assert isinstance(child_env, dict)
    assert child_env[SANDBOX_ACTIVE_ENV_VAR] == "1"


def test_tool_event_lines_are_forwarded_once_and_other_stderr_is_preserved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    event_line = '\x1eOTHRYS_TOOL_EVENT:{"type":"tool:start","tool":"read","input":{}}\n'

    def fake_run_isolated(argv: tuple[str, ...], **kwargs: object) -> subprocess.CompletedProcess[str]:
        callback = kwargs.get("on_stderr_line")
        assert callable(callback)
        callback(event_line)
        callback("worker diagnostic\n")
        return subprocess.CompletedProcess(argv, 0, "ok", event_line + "worker diagnostic\n")

    monkeypatch.setattr(sandbox_runner, "run_isolated", fake_run_isolated)
    monkeypatch.setattr("sys.argv", [
        "sandbox_runner",
        "--workdir", str(tmp_path),
        "--timeout", "15",
        "--pass-env", "OTHRYS_EVENT_STREAM",
        "--", "python3", "-m", "talos",
    ])
    monkeypatch.setenv("OTHRYS_EVENT_STREAM", "1")

    assert sandbox_runner.main() == 0
    captured = capsys.readouterr()

    assert captured.out == "ok"
    assert captured.err.count(event_line) == 1
    assert captured.err.count("worker diagnostic\n") == 1


@pytest.mark.skipif(
    sys.platform != "darwin" or shutil.which("sandbox-exec") is None,
    reason="requires macOS Seatbelt",
)
def test_isolated_stderr_callback_streams_before_worker_exit(tmp_path: Path) -> None:
    event_received = threading.Event()
    result: list[subprocess.CompletedProcess[str]] = []
    failure: list[BaseException] = []

    def run() -> None:
        try:
            result.append(run_isolated(
                (
                    sys.executable,
                    "-c",
                    "import sys,time; print('tool-event', file=sys.stderr, flush=True); time.sleep(1)",
                ),
                workdir=tmp_path,
                timeout=5,
                write_paths=(tmp_path,),
                on_stderr_line=lambda line: event_received.set() if line == "tool-event\n" else None,
            ))
        except BaseException as error:
            failure.append(error)

    worker = threading.Thread(target=run)
    worker.start()
    assert event_received.wait(2)
    assert worker.is_alive()
    worker.join(5)

    assert not worker.is_alive()
    assert failure == []
    assert result[0].stderr == "tool-event\n"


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

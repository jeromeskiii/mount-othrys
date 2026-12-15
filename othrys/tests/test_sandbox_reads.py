"""The sandbox read boundary.

The worker reads the OS runtime, its own toolchains and environment, the
workdir, and its declared write roots. Everything else on the host stays
unreadable, including the rest of the home directory.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from othrys import sandbox
from othrys.sandbox import run_isolated


def _sandbox_available() -> bool:
    if sys.platform == "darwin":
        return True
    if sys.platform == "linux":
        import shutil

        return shutil.which("bwrap") is not None
    return False


requires_sandbox = pytest.mark.skipif(
    not _sandbox_available(),
    reason="no OS sandbox backend on this platform",
)


@requires_sandbox
def test_the_workdir_stays_readable(tmp_path: Path) -> None:
    workdir = tmp_path / "work"
    workdir.mkdir()
    (workdir / "note.txt").write_text("visible\n")

    result = run_isolated(
        ["/bin/sh", "-c", "cat note.txt"],
        workdir=workdir,
        timeout=10,
        write_paths=[workdir],
    )

    assert result.returncode == 0
    assert result.stdout.strip() == "visible"


@requires_sandbox
def test_home_files_outside_the_allowlist_are_unreadable(tmp_path: Path) -> None:
    """Broad host reads are gone: a plain file in the home directory is unreadable."""
    workdir = tmp_path / "work"
    workdir.mkdir()
    probe = Path.home() / f".othrys-sandbox-read-probe-{os.getpid()}"
    probe.write_text("PRIVATE\n")
    try:
        result = run_isolated(
            ["/bin/sh", "-c", f'cat "{probe}"'],
            workdir=workdir,
            timeout=10,
            write_paths=[workdir],
        )
    finally:
        probe.unlink(missing_ok=True)

    assert result.returncode != 0
    assert "PRIVATE" not in result.stdout


def test_read_roots_does_not_grant_the_home_directory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = Path.home().resolve()
    monkeypatch.setattr(sandbox.sys, "path", [str(home)])

    roots = sandbox._read_roots(tmp_path)

    assert home not in roots


def test_bwrap_builds_a_restricted_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The bubblewrap backend must not bind the host root read-only."""
    captured: list[list[str]] = []
    captured_envs: list[dict[str, str]] = []

    def fake_which(name: str) -> str | None:
        return "/usr/bin/bwrap" if name == "bwrap" else None

    def fake_run(argv: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        captured.append(list(argv))
        child_env = kwargs["env"]
        assert isinstance(child_env, dict)
        captured_envs.append(child_env)
        return subprocess.CompletedProcess(argv, 0, "", "")

    library = tmp_path / "library"
    library.mkdir()
    lib_alias = tmp_path / "lib"
    lib_alias.symlink_to(library, target_is_directory=True)

    monkeypatch.setenv("LD_LIBRARY_PATH", "/host/python/lib")
    monkeypatch.setenv("LD_PRELOAD", "/host/injected.so")
    monkeypatch.setattr(sandbox.shutil, "which", fake_which)
    monkeypatch.setattr(sandbox, "_read_roots", lambda *_args: (library, lib_alias))
    monkeypatch.setattr(sandbox.subprocess, "run", fake_run)

    sandbox._run_bwrap_isolated(
        ["/bin/sh", "-c", "true"],
        workdir=tmp_path,
        timeout=5,
        write_paths=(tmp_path,),
    )

    argv = captured[0]
    assert argv[:3] == ["/usr/bin/bwrap", "--unshare-all", "--die-with-parent"]
    assert "--tmpfs" in argv and argv[argv.index("--tmpfs") + 1] == "/"
    assert "--ro-bind" in argv
    assert str(tmp_path.resolve()) in argv
    symlink_index = argv.index("--symlink")
    assert argv[symlink_index + 1:symlink_index + 3] == [str(library), str(lib_alias)]
    assert "LD_LIBRARY_PATH" not in captured_envs[0]
    assert "LD_PRELOAD" not in captured_envs[0]

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path


class SandboxUnavailableError(RuntimeError):
    pass


_SAFE_ENV_VARS = frozenset({
    "PATH", "HOME", "LANG", "LC_ALL", "SHELL", "USER", "LOGNAME",
    "TMPDIR", "TERM", "PWD", "PYTHONPATH", "VIRTUAL_ENV", "NODE_PATH",
})


def safe_env(
    source: Mapping[str, str] | None = None,
    *,
    allowed_extra: Iterable[str] = (),
) -> dict[str, str]:
    """Return a child environment without unrelated inherited secrets."""
    values = source if source is not None else os.environ
    allowed = _SAFE_ENV_VARS | frozenset(allowed_extra)
    return {key: value for key, value in values.items() if key in allowed}


def run_isolated(
    argv: Sequence[str],
    *,
    workdir: Path,
    timeout: int,
    env: Mapping[str, str] | None = None,
    write_paths: Iterable[Path] | None = None,
) -> subprocess.CompletedProcess[str]:
    if sys.platform != "darwin":
        raise SandboxUnavailableError("Refused: macOS Seatbelt isolation is unavailable on this platform")

    sandbox_exec = shutil.which("sandbox-exec")
    if sandbox_exec is None:
        raise SandboxUnavailableError("Refused: macOS Seatbelt isolation is unavailable")

    resolved_workdir = workdir.resolve()
    executable = Path(argv[0])
    executable_path = Path(shutil.which(argv[0]) or argv[0]).resolve()
    runtime = Path(sys.executable).resolve()
    node = shutil.which("node")
    python_app = runtime.parent.parent / "Resources" / "Python.app" / "Contents" / "MacOS" / "Python"
    child_paths = tuple(dict.fromkeys([
        executable,
        executable_path,
        Path(sys.executable),
        runtime,
        *([python_app] if python_app.exists() else []),
        Path("/bin/sh"),
        Path("/bin/bash"),
        Path("/usr/bin/env"),
        *([Path(node), Path(node).resolve()] if node else []),
    ]))
    roots = tuple(path.resolve() for path in (write_paths if write_paths is not None else (resolved_workdir,)))
    return subprocess.run(
        (sandbox_exec, "-p", _seatbelt_profile(resolved_workdir, child_paths, roots), str(executable_path), *argv[1:]),
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=env,
    )


def _seatbelt_profile(
    workdir: Path,
    executable_paths: tuple[Path, ...],
    write_paths: tuple[Path, ...] | None = None,
) -> str:
    exec_rules = " ".join(f'(literal "{_quote(path)}")' for path in executable_paths)
    home = Path.home().resolve()
    protected_paths = (
        home / ".ssh",
        home / ".aws",
        home / ".azure",
        home / ".config" / "gcloud",
        home / ".config" / "gh",
        home / ".docker" / "config.json",
        home / ".kube",
        home / ".npmrc",
        home / ".git-credentials",
        Path("/private/var/root"),
    )
    deny_read_rules = " ".join(f'(subpath "{_quote(path)}")' for path in protected_paths)
    roots = write_paths if write_paths is not None else (workdir,)
    write_rules = " ".join(f'(subpath "{_quote(path)}")' for path in roots)
    return "\n".join((
        "(version 1)",
        "(deny default)",
        "(deny network*)",
        "(allow process-fork)",
        f"(allow process-exec* {exec_rules})",
        "(allow signal (target self))",
        "(allow sysctl-read)",
        "(allow file-read*)",
        f"(deny file-read* {deny_read_rules})",
        f'(allow file-write* {write_rules} (literal "/dev/null") (literal "/dev/zero"))',
    ))


def _quote(path: Path) -> str:
    return str(path).replace("\\", "\\\\").replace('"', '\\"')

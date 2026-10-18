from __future__ import annotations

import shutil
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path


class SandboxUnavailableError(RuntimeError):
    pass


def run_isolated(
    argv: Sequence[str],
    *,
    workdir: Path,
    timeout: int,
    env: Mapping[str, str] | None = None,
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
    child_paths = tuple(dict.fromkeys([
        executable,
        executable_path,
        Path(sys.executable),
        runtime,
        Path("/bin/sh"),
        Path("/usr/bin/env"),
        *([Path(node), Path(node).resolve()] if node else []),
    ]))
    return subprocess.run(
        (sandbox_exec, "-p", _seatbelt_profile(resolved_workdir, child_paths), str(executable_path), *argv[1:]),
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=env,
    )


def _seatbelt_profile(workdir: Path, executable_paths: tuple[Path, ...]) -> str:
    exec_rules = " ".join(f'(literal "{_quote(path)}")' for path in executable_paths)
    return "\n".join((
        "(version 1)",
        "(deny default)",
        "(deny network*)",
        "(allow process*)",
        f"(allow process-exec {exec_rules})",
        "(allow sysctl-read)",
        "(allow mach-lookup)",
        "(allow file-read*)",
        f'(allow file-write* (subpath "{_quote(workdir)}") (subpath "/dev"))',
    ))


def _quote(path: Path) -> str:
    return str(path).replace("\\", "\\\\").replace('"', '\\"')

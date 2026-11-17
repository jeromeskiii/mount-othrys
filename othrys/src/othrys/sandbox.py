from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path


class SandboxUnavailableError(RuntimeError):
    pass


MAX_CPU_SEC_ENV_VAR = "OTHRYS_MAX_CPU_SEC"
MAX_FILE_BYTES_ENV_VAR = "OTHRYS_MAX_FILE_BYTES"
CORRELATION_ID_ENV_VAR = "OTHRYS_CORRELATION_ID"

_SAFE_ENV_VARS = frozenset({
    "PATH", "HOME", "LANG", "LC_ALL", "SHELL", "USER", "LOGNAME",
    "TMPDIR", "TERM", "PWD", "PYTHONPATH", "VIRTUAL_ENV", "NODE_PATH",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "OTHRYS_WRITABLE_PATHS", "OTHRYS_ALLOWED_TOOLS",
    MAX_CPU_SEC_ENV_VAR, MAX_FILE_BYTES_ENV_VAR, CORRELATION_ID_ENV_VAR,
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
    max_cpu_seconds: int | None = None,
    max_file_size_bytes: int | None = None,
    allow_network: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Run a command under OS-level isolation.

    `allow_network` exists for the one case that genuinely needs egress: a
    Titan worker that is itself dispatched to another Titan has to reach the
    model provider. Every other boundary — filesystem writes, the executable
    allowlist, the resource ceilings — is unchanged. It defaults to False, so
    the verifier and the tool-level `bash` calls keep denying the network.
    """
    if sys.platform == "linux":
        return _run_bwrap_isolated(
            argv,
            workdir=workdir,
            timeout=timeout,
            env=env,
            write_paths=write_paths,
            max_cpu_seconds=max_cpu_seconds,
            max_file_size_bytes=max_file_size_bytes,
            allow_network=allow_network,
        )
    if sys.platform != "darwin":
        raise SandboxUnavailableError(f"Refused: isolation is unavailable on platform '{sys.platform}'")

    sandbox_exec = shutil.which("sandbox-exec")
    if sandbox_exec is None:
        raise SandboxUnavailableError("Refused: macOS Seatbelt isolation is unavailable")

    resolved_workdir = workdir.resolve()
    executable = Path(argv[0])
    executable_path = Path(shutil.which(argv[0]) or argv[0]).resolve()

    # On macOS, /usr/bin/git and /usr/bin/make are xcrun wrappers that break in sandboxes without Xcode permissions.
    # Prefer the underlying developer tools binary if available.
    if argv[0] in ("git", "make") and str(executable_path) in ("/usr/bin/git", "/usr/bin/make"):
        for candidate in (
            Path(f"/Applications/Xcode.app/Contents/Developer/usr/bin/{argv[0]}"),
            Path(f"/Library/Developer/CommandLineTools/usr/bin/{argv[0]}"),
        ):
            if candidate.exists():
                executable_path = candidate
                break

    runtime = Path(sys.executable).resolve()
    node = shutil.which("node")
    rustc = shutil.which("rustc")
    cargo = shutil.which("cargo")
    cc = shutil.which("cc")
    clang = shutil.which("clang")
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
        *([Path(rustc), Path(rustc).resolve()] if rustc else []),
        *([Path(cargo), Path(cargo).resolve()] if cargo else []),
        *([Path(cc), Path(cc).resolve()] if cc else []),
        *([Path(clang), Path(clang).resolve()] if clang else []),
        Path("/usr/bin/cc"),
        Path("/usr/bin/clang"),
        Path("/usr/bin/readlink"),
        Path("/usr/bin/sed"),
        Path("/usr/bin/printf"),
        Path("/usr/bin/uname"),
        Path("/usr/bin/dirname"),
        Path("/usr/bin/basename"),
        Path("/bin/pwd"),
    ]))
    roots = tuple(path.resolve() for path in (write_paths if write_paths is not None else (resolved_workdir,)))

    env_map = dict(env if env is not None else os.environ)
    cpu_limit = max_cpu_seconds
    if cpu_limit is None:
        raw_cpu = env_map.get(MAX_CPU_SEC_ENV_VAR) or os.environ.get(MAX_CPU_SEC_ENV_VAR)
        if raw_cpu and raw_cpu.isdigit():
            cpu_limit = int(raw_cpu)

    file_limit = max_file_size_bytes
    if file_limit is None:
        raw_file = env_map.get(MAX_FILE_BYTES_ENV_VAR) or os.environ.get(MAX_FILE_BYTES_ENV_VAR)
        if raw_file and raw_file.isdigit():
            file_limit = int(raw_file)

    def _apply_rlimits() -> None:
        try:
            import resource

            if cpu_limit is not None and cpu_limit > 0:
                resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
            if file_limit is not None and file_limit > 0:
                resource.setrlimit(resource.RLIMIT_FSIZE, (file_limit, file_limit))
        except Exception:
            pass

    return subprocess.run(
        (sandbox_exec, "-p", _seatbelt_profile(resolved_workdir, child_paths, roots, allow_network), str(executable_path), *argv[1:]),
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=env,
        preexec_fn=_apply_rlimits,
    )


def _seatbelt_profile(
    workdir: Path,
    executable_paths: tuple[Path, ...],
    write_paths: tuple[Path, ...] | None = None,
    allow_network: bool = False,
) -> str:
    exec_rules = " ".join(f'(literal "{_quote(path)}")' for path in executable_paths)
    toolchains = [
        path for path in (
            Path("/Applications/Xcode.app/Contents/Developer"),
            Path("/Library/Developer/CommandLineTools"),
            Path("/opt/homebrew"),
            Path("/usr/local"),
            Path("/bin"),
            Path("/usr/bin"),
            Path.home() / ".local",
            Path.home() / "go",
        ) if path.exists()
    ]
    toolchain_rules = " ".join(f'(subpath "{_quote(path)}")' for path in toolchains)
    extra_exec = f" {toolchain_rules}" if toolchain_rules else ""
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
    # `(deny default)` already denies the network; the explicit rule is what
    # makes the intent readable and lets a dispatched worker opt in.
    network_rule = "(allow network*)" if allow_network else "(deny network*)"
    return "\n".join((
        "(version 1)",
        "(deny default)",
        network_rule,
        "(allow process-fork)",
        f'(allow process-exec* {exec_rules}{extra_exec} (subpath "{_quote(workdir)}"))',
        "(allow signal (target self))",
        "(allow sysctl-read)",
        "(allow file-read*)",
        f"(deny file-read* {deny_read_rules})",
        f'(allow file-write* {write_rules} (literal "/dev/null") (literal "/dev/zero"))',
    ))


def _quote(path: Path) -> str:
    return str(path).replace("\\", "\\\\").replace('"', '\\"')


def _run_bwrap_isolated(
    argv: Sequence[str],
    *,
    workdir: Path,
    timeout: int,
    env: Mapping[str, str] | None = None,
    write_paths: Iterable[Path] | None = None,
    max_cpu_seconds: int | None = None,
    max_file_size_bytes: int | None = None,
    allow_network: bool = False,
) -> subprocess.CompletedProcess[str]:
    bwrap = shutil.which("bwrap")
    if bwrap is None:
        raise SandboxUnavailableError("Refused: Linux isolation requires 'bwrap' (bubblewrap)")

    resolved_workdir = workdir.resolve()
    roots = tuple(path.resolve() for path in (write_paths if write_paths is not None else (resolved_workdir,)))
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
        Path("/root"),
    )

    bwrap_cmd: list[str] = [
        bwrap,
        "--unshare-all",
        "--die-with-parent",
        "--ro-bind", "/", "/",
        "--proc", "/proc",
        "--dev", "/dev",
        "--tmpfs", "/tmp",
    ]
    if allow_network:
        # `--unshare-all` isolates the network namespace; a worker that has to
        # reach the model provider needs the host's network back.
        bwrap_cmd.append("--share-net")
    for root in roots:
        bwrap_cmd.extend(["--bind", str(root), str(root)])
    for protected in protected_paths:
        if protected.exists():
            bwrap_cmd.extend(["--tmpfs", str(protected)])

    bwrap_cmd.extend([
        "--chdir", str(resolved_workdir),
        "--",
        *argv,
    ])

    env_map = dict(env if env is not None else os.environ)
    cpu_limit = max_cpu_seconds
    if cpu_limit is None:
        raw_cpu = env_map.get(MAX_CPU_SEC_ENV_VAR) or os.environ.get(MAX_CPU_SEC_ENV_VAR)
        if raw_cpu and raw_cpu.isdigit():
            cpu_limit = int(raw_cpu)

    file_limit = max_file_size_bytes
    if file_limit is None:
        raw_file = env_map.get(MAX_FILE_BYTES_ENV_VAR) or os.environ.get(MAX_FILE_BYTES_ENV_VAR)
        if raw_file and raw_file.isdigit():
            file_limit = int(raw_file)

    def _apply_rlimits() -> None:
        try:
            import resource

            if cpu_limit is not None and cpu_limit > 0:
                resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
            if file_limit is not None and file_limit > 0:
                resource.setrlimit(resource.RLIMIT_FSIZE, (file_limit, file_limit))
        except Exception:
            pass

    return subprocess.run(
        bwrap_cmd,
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=env,
        preexec_fn=_apply_rlimits,
    )

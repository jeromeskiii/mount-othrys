from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, TextIO


class SandboxUnavailableError(RuntimeError):
    pass


MAX_CPU_SEC_ENV_VAR = "OTHRYS_MAX_CPU_SEC"
MAX_FILE_BYTES_ENV_VAR = "OTHRYS_MAX_FILE_BYTES"
MAX_ADDRESS_SPACE_BYTES_ENV_VAR = "OTHRYS_MAX_ADDRESS_SPACE_BYTES"
MAX_PROCESSES_ENV_VAR = "OTHRYS_MAX_PROCESSES"
CORRELATION_ID_ENV_VAR = "OTHRYS_CORRELATION_ID"
SANDBOX_ACTIVE_ENV_VAR = "OTHRYS_SANDBOX_ACTIVE"

_SAFE_ENV_VARS = frozenset({
    "PATH", "HOME", "LANG", "LC_ALL", "SHELL", "USER", "LOGNAME",
    "TMPDIR", "TERM", "PWD", "PYTHONPATH", "VIRTUAL_ENV", "NODE_PATH",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "OTHRYS_WRITABLE_PATHS", "OTHRYS_ALLOWED_TOOLS",
    MAX_CPU_SEC_ENV_VAR, MAX_FILE_BYTES_ENV_VAR,
    MAX_ADDRESS_SPACE_BYTES_ENV_VAR, MAX_PROCESSES_ENV_VAR,
    CORRELATION_ID_ENV_VAR,
    SANDBOX_ACTIVE_ENV_VAR,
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


@dataclass(frozen=True)
class ResourceLimits:
    """The kernel ceilings applied to an isolated worker."""

    cpu_seconds: int | None = None
    file_size_bytes: int | None = None
    address_space_bytes: int | None = None
    processes: int | None = None


def _limit_from_env(
    env: Mapping[str, str],
    name: str,
) -> int | None:
    raw = env.get(name) or os.environ.get(name)
    if raw and raw.isdigit():
        value = int(raw)
        return value if value > 0 else None
    return None


def resolve_resource_limits(
    env: Mapping[str, str],
    *,
    max_cpu_seconds: int | None = None,
    max_file_size_bytes: int | None = None,
) -> ResourceLimits:
    """Read the requested ceilings, preferring an explicit argument over the environment."""
    return ResourceLimits(
        cpu_seconds=max_cpu_seconds if max_cpu_seconds is not None else _limit_from_env(env, MAX_CPU_SEC_ENV_VAR),
        file_size_bytes=(
            max_file_size_bytes if max_file_size_bytes is not None else _limit_from_env(env, MAX_FILE_BYTES_ENV_VAR)
        ),
        address_space_bytes=_limit_from_env(env, MAX_ADDRESS_SPACE_BYTES_ENV_VAR),
        processes=_limit_from_env(env, MAX_PROCESSES_ENV_VAR),
    )


def apply_resource_limits(limits: ResourceLimits) -> None:
    """Apply the ceilings to this process, which becomes the sandboxed child.

    The ceilings are best-effort: a platform without `resource` still runs, it
    runs without them. Every ceiling is opt-in, so an unset limit leaves the
    corresponding resource untouched.
    """
    try:
        import resource
    except ImportError:
        return

    ceilings = (
        (resource.RLIMIT_CPU, limits.cpu_seconds),
        (resource.RLIMIT_FSIZE, limits.file_size_bytes),
        (resource.RLIMIT_AS, limits.address_space_bytes),
        (resource.RLIMIT_NPROC, limits.processes),
    )
    for which, value in ceilings:
        if value is None or value <= 0:
            continue
        try:
            resource.setrlimit(which, (value, value))
        except (ValueError, OSError):
            # A limit the kernel refuses is a missing ceiling, not a failed run.
            continue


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
    on_stderr_line: Callable[[str], None] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run a command under OS-level isolation.

    `allow_network` exists for the one case that needs egress: a Titan worker
    that a Titan dispatched has to reach the model provider. Every other
    boundary stays in force, the filesystem writes, the executable allowlist and
    the resource ceilings. It defaults to False, so the verifier and the
    tool-level `bash` calls keep denying the network.
    """
    child_env = dict(env if env is not None else os.environ)
    limits = resolve_resource_limits(
        child_env,
        max_cpu_seconds=max_cpu_seconds,
        max_file_size_bytes=max_file_size_bytes,
    )

    # sandbox_runner launches a Titan worker. The outer sandbox already
    # constrains its verification and tool calls, so wrapping them in
    # Seatbelt/bwrap again can deny the nested launcher itself. Keep the same
    # environment, limits, timeout, and streaming behavior, but re-exec the
    # requested command inside the existing sandbox.
    if child_env.get(SANDBOX_ACTIVE_ENV_VAR) == "1":
        return _run_direct(
            argv,
            workdir=workdir.resolve(),
            timeout=timeout,
            env=child_env,
            limits=limits,
            on_stderr_line=on_stderr_line,
        )

    # The marker belongs in the child's scrubbed environment so nested
    # run_isolated calls take the direct path above.
    child_env[SANDBOX_ACTIVE_ENV_VAR] = "1"
    if sys.platform == "linux":
        return _run_bwrap_isolated(
            argv,
            workdir=workdir,
            timeout=timeout,
            env=child_env,
            write_paths=write_paths,
            max_cpu_seconds=max_cpu_seconds,
            max_file_size_bytes=max_file_size_bytes,
            allow_network=allow_network,
            on_stderr_line=on_stderr_line,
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

    command = (
        sandbox_exec, "-p",
        _seatbelt_profile(resolved_workdir, child_paths, roots, allow_network),
        str(executable_path), *argv[1:],
    )
    if on_stderr_line:
        return _run_with_stderr_callback(
            command,
            cwd=str(resolved_workdir),
            timeout=timeout,
            env=child_env,
            preexec_fn=lambda: apply_resource_limits(limits),
            on_stderr_line=on_stderr_line,
        )
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=child_env,
        preexec_fn=lambda: apply_resource_limits(limits),
    )


def _run_direct(
    argv: Sequence[str],
    *,
    workdir: Path,
    timeout: int,
    env: Mapping[str, str],
    limits: ResourceLimits,
    on_stderr_line: Callable[[str], None] | None,
) -> subprocess.CompletedProcess[str]:
    if on_stderr_line:
        return _run_with_stderr_callback(
            argv,
            cwd=str(workdir),
            timeout=timeout,
            env=env,
            preexec_fn=lambda: apply_resource_limits(limits),
            on_stderr_line=on_stderr_line,
        )
    return subprocess.run(
        argv,
        capture_output=True,
        text=True,
        cwd=str(workdir),
        timeout=timeout,
        env=env,
        preexec_fn=lambda: apply_resource_limits(limits),
    )


def _run_with_stderr_callback(
    argv: Sequence[str],
    *,
    cwd: str,
    timeout: int,
    env: Mapping[str, str] | None,
    preexec_fn: Callable[[], None],
    on_stderr_line: Callable[[str], None],
) -> subprocess.CompletedProcess[str]:
    process = subprocess.Popen(
        argv,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        preexec_fn=preexec_fn,
    )
    assert process.stdout is not None
    assert process.stderr is not None
    stdout: list[str] = []
    stderr: list[str] = []

    def collect(stream: TextIO, output: list[str], forward: bool = False) -> None:
        for line in iter(stream.readline, ""):
            output.append(line)
            if forward:
                try:
                    on_stderr_line(line)
                except Exception:
                    pass
        stream.close()

    readers = [
        threading.Thread(target=collect, args=(process.stdout, stdout), daemon=True),
        threading.Thread(target=collect, args=(process.stderr, stderr, True), daemon=True),
    ]
    for reader in readers:
        reader.start()
    try:
        returncode = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired as error:
        process.kill()
        process.wait()
        for reader in readers:
            reader.join()
        raise subprocess.TimeoutExpired(
            argv,
            timeout,
            output="".join(stdout),
            stderr="".join(stderr),
        ) from error
    for reader in readers:
        reader.join()
    return subprocess.CompletedProcess(argv, returncode, "".join(stdout), "".join(stderr))


# Host paths the worker must read to start at all: the OS runtime, the
# toolchains the executable allowlist needs, and the platform temporary
# directories. `_read_roots` adds the worker's own runtime, its Python
# environment, the workdir, and the write roots on top of these.
_SYSTEM_READ_PATHS = (
    Path("/System"),
    Path("/Library"),
    Path("/usr"),
    Path("/bin"),
    Path("/sbin"),
    Path("/lib"),
    Path("/lib32"),
    Path("/lib64"),
    Path("/etc"),
    Path("/private/etc"),
    Path("/var"),
    Path("/private/var"),
    Path("/run"),
    Path("/tmp"),
    Path("/private/tmp"),
    Path("/dev"),
    Path("/opt"),
    Path("/Applications/Xcode.app/Contents/Developer"),
    Path("/Library/Developer/CommandLineTools"),
)


def _protected_paths(home: Path) -> tuple[Path, ...]:
    """Credential stores masked even inside a readable root.

    The temporary-directory roots are readable so tools can use them, and on
    Linux and CI a home directory can live under one of them. The deny list is
    the second layer; the first is the read allowlist from `_read_roots`.
    """
    return (
        # Seatbelt requires root read access to start macOS command-line
        # programs. Mask the whole home directory after that broad runtime
        # grant; project and explicit write roots remain readable outside it.
        home,
        home / ".ssh",
        home / ".aws",
        home / ".azure",
        home / ".config" / "gcloud",
        home / ".config" / "gh",
        home / ".docker" / "config.json",
        home / ".kube",
        home / ".npmrc",
        home / ".git-credentials",
        home / ".netrc",
        home / ".pypirc",
        home / ".gnupg",
        Path("/private/var/root"),
        Path("/root"),
    )


def _read_roots(
    workdir: Path,
    write_paths: Iterable[Path] = (),
    executable_paths: Iterable[Path] = (),
) -> tuple[Path, ...]:
    """Return the only host trees a sandboxed worker may read.

    A credential denylist leaks everything it forgot to name: other projects,
    other users' checkouts, and every config file under the home directory.
    The boundary is an allowlist instead: the OS runtime, the installed
    toolchains, the worker's own Python environment and sys.path entries, the
    workdir, and the declared write roots.
    """
    home = Path.home().resolve()
    candidates: list[Path] = [*_SYSTEM_READ_PATHS, workdir, *write_paths]
    candidates.extend((
        home / ".local",
        home / "go",
        home / ".nvm",
        home / ".pyenv",
        home / ".rustup",
        home / ".cargo" / "bin",
    ))
    for entry in sys.path:
        if entry:
            candidates.append(Path(entry))
    for prefix in (sys.prefix, sys.base_prefix):
        candidates.append(Path(prefix))
    for executable in executable_paths:
        path = Path(executable)
        candidates.append(path)
        parent = path.parent
        if parent != Path("/"):
            candidates.append(parent)
    roots: list[Path] = []
    for candidate in candidates:
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        # A sys.path entry can be the home directory itself. Granting that
        # directory as a subpath defeats the boundary by making every file in
        # the home directory readable; worker runtimes must name a narrower
        # directory instead.
        if resolved == Path.home().resolve():
            continue
        # Keep the path as written as well as its resolved target: on macOS
        # `/var`, `/tmp`, and `/etc` are symlinks, and a worker that opens a
        # path through one of those links needs read access to the link
        # itself and to the real directory behind it.
        paths = (candidate, resolved) if candidate.is_absolute() else (resolved,)
        for path in paths:
            if str(path) == "/" or not path.exists():
                continue
            roots.append(path)
    return tuple(dict.fromkeys(roots))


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
            Path.home() / ".nvm",
        ) if path.exists()
    ]
    toolchain_rules = " ".join(f'(subpath "{_quote(path)}")' for path in toolchains)
    extra_exec = f" {toolchain_rules}" if toolchain_rules else ""
    home = Path.home().resolve()
    protected_paths = _protected_paths(home)
    deny_read_rules = " ".join(f'(subpath "{_quote(path)}")' for path in protected_paths)
    roots = write_paths if write_paths is not None else (workdir,)
    write_rules = " ".join(f'(subpath "{_quote(path)}")' for path in roots)
    read_roots = _read_roots(workdir, roots, executable_paths)
    # macOS needs a root read grant to start a command-line tool. Re-grant only
    # the allowlisted runtime/toolchain subtrees under $HOME after masking the
    # home directory, so a user's ordinary files remain unreadable.
    home_read_rules = " ".join(
        f'(subpath "{_quote(path)}")'
        for path in read_roots
        if path.is_relative_to(home)
    )
    # Programs stat the filesystem root itself and every ancestor of a path
    # they resolve (Node walks to `/Users` to realpath its own install). A
    # subpath rule for `/usr` does not match those directories, and startup
    # aborts without the metadata read. Metadata alone lets a program stat a
    # parent directory without listing it or reading its files.
    traversal: set[Path] = set()
    for path in (*read_roots, *roots, workdir):
        for parent in Path(path).parents:
            if str(parent) != "/":
                traversal.add(parent)
    traversal_rules = " ".join(
        f'(literal "{_quote(path)}")' for path in sorted(traversal)
    )
    metadata_rules = f'(literal "/") {traversal_rules}'
    # macOS command-line programs need read access to the filesystem root to
    # start. `_protected_paths` masks the whole home directory afterward, so
    # the runtime grant does not expose user files.
    read_rules = '(literal "/") ' + " ".join(
        f'(subpath "{_quote(path)}")' for path in read_roots
    )
    # Git needs the user's identity, not the credential store next to it.
    gitconfig = home / ".gitconfig"
    if gitconfig.exists():
        read_rules += f' (literal "{_quote(gitconfig)}")'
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
        f'(allow file-read-metadata {metadata_rules})',
        f'(allow file-read* {read_rules})',
        f"(deny file-read* {deny_read_rules})",
        *([f'(allow file-read* {home_read_rules})'] if home_read_rules else []),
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
    on_stderr_line: Callable[[str], None] | None = None,
) -> subprocess.CompletedProcess[str]:
    bwrap = shutil.which("bwrap")
    if bwrap is None:
        raise SandboxUnavailableError("Refused: Linux isolation requires 'bwrap' (bubblewrap)")

    resolved_workdir = workdir.resolve()
    roots = tuple(path.resolve() for path in (write_paths if write_paths is not None else (resolved_workdir,)))
    home = Path.home().resolve()
    protected_paths = _protected_paths(home)
    found = shutil.which(argv[0]) if argv else None
    executable = (Path(found) if found else Path(argv[0]) if argv else resolved_workdir).resolve()
    read_roots = _read_roots(resolved_workdir, roots, (executable,))
    # `/proc`, `/dev`, and `/tmp` get dedicated mounts below instead of a
    # host bind, so drop them from the allowlist before binding.
    dedicated = {Path("/proc"), Path("/dev"), Path("/tmp")}
    read_roots = tuple(path for path in read_roots if path not in dedicated)

    bwrap_cmd: list[str] = [
        bwrap,
        "--unshare-all",
        "--die-with-parent",
        "--tmpfs", "/",
    ]
    # The new root starts empty. Recreate the directory chain for every
    # allowlisted tree, then bind each one read-only: a worker can read the
    # runtime and its own environment, not the rest of the host.
    mount_dirs: set[Path] = set()
    for path in read_roots:
        for parent in path.parents:
            if str(parent) != "/":
                mount_dirs.add(parent)
    for path in sorted(mount_dirs, key=lambda item: len(item.parts)):
        bwrap_cmd.extend(["--dir", str(path)])
    # Preserve host symlink layout (for example `/lib -> /usr/lib`) instead
    # of turning an alias into a bind-mounted directory. The dynamic loader
    # depends on those aliases when resolving libc inside the new root.
    real_read_roots = [path for path in read_roots if not path.is_symlink()]
    symlink_read_roots = [path for path in read_roots if path.is_symlink()]
    for path in real_read_roots:
        bwrap_cmd.extend(["--ro-bind", str(path), str(path)])
    for path in symlink_read_roots:
        bwrap_cmd.extend(["--symlink", str(path.resolve()), str(path)])
    bwrap_cmd.extend(["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"])
    if allow_network:
        # `--unshare-all` isolates the network namespace; a worker that has to
        # reach the model provider needs the host's network back.
        bwrap_cmd.append("--share-net")
    # Keep the workdir visible but read-only: the worker's command and cwd live
    # there, and the /tmp tmpfs above hides both when the workdir itself is not
    # a declared write root. Only the roots below stay writable.
    bwrap_cmd.extend(["--ro-bind", str(resolved_workdir), str(resolved_workdir)])
    for root in roots:
        bwrap_cmd.extend(["--bind", str(root), str(root)])
    for protected in protected_paths:
        # Only paths inside a bound root are visible in the new root, so only
        # those need masking; creating the mount point first keeps the mask
        # safe when the path exists on the host but not under a bound root.
        if not protected.exists():
            continue
        if not any(protected.is_relative_to(root) for root in (*read_roots, resolved_workdir, *roots)):
            continue
        bwrap_cmd.extend(["--dir", str(protected.parent)])
        # A tmpfs needs a mount-point directory. Hosted runners carry a regular
        # file here (for example ~/.docker/config.json), and mounting a tmpfs
        # over it aborts bwrap before the worker ever starts. Overlay files with
        # an empty device instead; both forms hide the protected content.
        if protected.is_dir():
            bwrap_cmd.extend(["--dir", str(protected), "--tmpfs", str(protected)])
        else:
            bwrap_cmd.extend(["--ro-bind", "/dev/null", str(protected)])

    bwrap_cmd.extend([
        "--chdir", str(resolved_workdir),
        "--",
        *argv,
    ])

    env_map = dict(env if env is not None else os.environ)
    # A hosted Python setup can export its own loader directory. Once bwrap
    # pivots into the restricted root, that host loader path can make bwrap
    # fail before it launches the requested command. Do not carry loader
    # overrides across the boundary.
    env_map.pop("LD_LIBRARY_PATH", None)
    env_map.pop("LD_PRELOAD", None)
    limits = resolve_resource_limits(
        env_map,
        max_cpu_seconds=max_cpu_seconds,
        max_file_size_bytes=max_file_size_bytes,
    )

    if on_stderr_line:
        return _run_with_stderr_callback(
            bwrap_cmd,
            cwd=str(resolved_workdir),
            timeout=timeout,
            env=env_map,
            preexec_fn=lambda: apply_resource_limits(limits),
            on_stderr_line=on_stderr_line,
        )
    return subprocess.run(
        bwrap_cmd,
        capture_output=True,
        text=True,
        cwd=str(resolved_workdir),
        timeout=timeout,
        env=env_map,
        preexec_fn=lambda: apply_resource_limits(limits),
    )

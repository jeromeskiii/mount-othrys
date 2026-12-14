from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Final

from .command_policy import parse_command
from .sandbox import SandboxUnavailableError, run_isolated, safe_env


MAX_OUTPUT_CHARS = 16_000
DEFAULT_TIMEOUT = 120
ALL_TOOLS: Final = frozenset({"bash", "read", "write", "edit", "list_dir"})

#: Engine-set variable carrying the Titan's resolved tool allowlist (D-3).
ALLOWED_TOOLS_ENV_VAR: Final = "OTHRYS_ALLOWED_TOOLS"
WRITABLE_PATHS_ENV_VAR: Final = "OTHRYS_WRITABLE_PATHS"

@dataclass
class ToolContext:
    workdir: Path
    timeout: int = DEFAULT_TIMEOUT
    allowed_tools: frozenset[str] = ALL_TOOLS
    writable_paths: tuple[str, ...] = (".",)

    @classmethod
    def from_env(
        cls,
        workdir: Path,
        *,
        timeout: int = DEFAULT_TIMEOUT,
        package_default: frozenset[str] = ALL_TOOLS,
    ) -> "ToolContext":
        """Build a context whose allowlist honours the engine's grant (D-3).

        The engine pins `OTHRYS_ALLOWED_TOOLS` on every spawn. This intersects
        that grant with the package's own default so the engine can only ever
        *narrow* a worker's permissions, never widen them: a Titan that ships
        read-only stays read-only even if a stale or hostile environment
        variable says otherwise. A malformed value gets rejected rather than
        ignored, because falling back without a word would re-open the hole the
        variable exists to close.
        """
        writable_paths = writable_roots_from_env(workdir)
        return cls(
            workdir=workdir,
            timeout=timeout,
            allowed_tools=narrow_by_env(package_default),
            writable_paths=writable_paths,
        )


def narrow_by_env(package_default: frozenset[str]) -> frozenset[str]:
    """Resolve the effective allowlist from the environment (D-3).

    Unset means "the package decides", which keeps a direct
    ``python -m atlas`` invocation working as it did before. A present empty
    value is an explicit grant of no tools. Intersect other set values with
    `package_default`.
    """
    raw = os.environ.get(ALLOWED_TOOLS_ENV_VAR)
    if raw is None:
        return package_default
    if not raw.strip():
        return frozenset()
    requested = frozenset(part.strip() for part in raw.split(",") if part.strip())
    unknown = requested - ALL_TOOLS
    if unknown:
        raise ValueError(
            f"{ALLOWED_TOOLS_ENV_VAR} names tools that do not exist: "
            f"{sorted(unknown)}; known tools are {sorted(ALL_TOOLS)}"
        )
    return requested & package_default


def writable_roots_from_env(workdir: Path) -> tuple[str, ...]:
    """Resolve engine-provided write roots without changing direct CLI defaults.

    An unset variable keeps the direct-CLI default of the workdir. A present
    empty value is an explicit read-only grant; treating it as "." would turn a
    read-only request into full workdir writes.
    """
    raw = os.environ.get(WRITABLE_PATHS_ENV_VAR)
    if raw is None:
        return (".",)
    if not raw.strip():
        return ()

    roots: list[str] = []
    for part in raw.split(","):
        root = part.strip()
        if not root:
            continue
        candidate = Path(root)
        if candidate.is_absolute() or ".." in candidate.parts:
            raise ValueError(f"{WRITABLE_PATHS_ENV_VAR} contains an unsafe path: {root}")
        resolved = (workdir / candidate).resolve()
        try:
            resolved.relative_to(workdir.resolve())
        except ValueError as error:
            raise ValueError(f"{WRITABLE_PATHS_ENV_VAR} escapes the workdir: {root}") from error
        roots.append(root)

    return tuple(roots)


def _truncate(s: str, limit: int = MAX_OUTPUT_CHARS) -> str:
    if len(s) <= limit:
        return s
    head = s[: limit // 2]
    tail = s[-limit // 2 :]
    omitted = len(s) - len(head) - len(tail)
    return f"{head}\n\n[... {omitted} chars truncated ...]\n\n{tail}"


def _resolve(ctx: ToolContext, raw: str) -> Path:
    p = Path(raw)
    if not p.is_absolute():
        p = (ctx.workdir / p).resolve()
    return p


def _under_workdir(ctx: ToolContext, p: Path) -> bool:
    try:
        p.resolve().relative_to(ctx.workdir.resolve())
        return True
    except ValueError:
        return False


def _under_write_scope(ctx: ToolContext, p: Path) -> bool:
    resolved = p.resolve()
    workdir = ctx.workdir.resolve()
    if not _under_workdir(ctx, resolved):
        return False
    return any(
        resolved == (workdir / root).resolve()
        or (workdir / root).resolve() in resolved.parents
        for root in ctx.writable_paths
    )


def _safe_env() -> dict[str, str]:
    return safe_env()


def tool_specs(ctx: ToolContext | None = None) -> list[dict[str, Any]]:
    allowed_tools = ctx.allowed_tools if ctx is not None else ALL_TOOLS
    specs = [
        {
            "name": "bash",
            "description": (
                "Run an approved validation or inspection command in the project working directory. "
                "Send one command with plain arguments: pipes, ; && ||, redirections, and "
                "$ substitutions get refused. To run more commands, call this tool again or use the "
                "read and list_dir tools. Returns combined stdout/stderr (truncated if huge). "
                "Has a 120s timeout."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "Shell command to execute"},
                    "timeout": {"type": "integer", "description": "Optional timeout seconds (default 120, max 600)"},
                },
                "required": ["command"],
            },
        },
        {
            "name": "read",
            "description": "Read a file from disk. Returns contents (truncated if huge). Path can be absolute or relative to workdir.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                },
                "required": ["path"],
            },
        },
        {
            "name": "write",
            "description": "Write a file, creating parent directories and overwriting existing content. The path must sit inside the project workdir.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path", "content"],
            },
        },
        {
            "name": "edit",
            "description": (
                "Replace exact text in a file. The old_string must occur once unless replace_all=true. "
                "The path must sit inside the project workdir."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "old_string": {"type": "string"},
                    "new_string": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                },
                "required": ["path", "old_string", "new_string"],
            },
        },
        {
            "name": "list_dir",
            "description": "List entries in a directory (one per line, dirs suffixed with '/').",
            "input_schema": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    ]
    return [spec for spec in specs if spec["name"] in allowed_tools]


def make_dispatcher(ctx: ToolContext) -> Callable[[str, dict[str, Any]], tuple[str, bool]]:
    def dispatch(name: str, args: dict[str, Any]) -> tuple[str, bool]:
        _emit_tool_event({"type": "tool:start", "tool": name, "input": args})
        try:
            if name not in ALL_TOOLS:
                output, is_error = f"Unknown tool: {name}", True
            elif name not in ctx.allowed_tools:
                output, is_error = f"Refused: tool not permitted: {name}", True
            elif name == "bash":
                output, is_error = _run_bash(ctx, args)
            elif name == "read":
                output, is_error = _do_read(ctx, args)
            elif name == "write":
                output, is_error = _do_write(ctx, args)
            elif name == "edit":
                output, is_error = _do_edit(ctx, args)
            elif name == "list_dir":
                output, is_error = _do_list(ctx, args)
            else:
                output, is_error = f"Unknown tool: {name}", True
        except Exception as e:
            output, is_error = f"{type(e).__name__}: {e}", True
        _emit_tool_event({
            "type": "tool:complete",
            "tool": name,
            "success": not is_error,
            "output": output[:300],
        })
        return output, is_error

    return dispatch


def _emit_tool_event(event: dict[str, Any]) -> None:
    if os.environ.get("OTHRYS_EVENT_STREAM") != "1":
        return
    try:
        print(f"\x1eOTHRYS_TOOL_EVENT:{json.dumps(event, separators=(',', ':'))}", file=sys.stderr, flush=True)
    except (OSError, TypeError, ValueError):
        pass


def _run_bash(ctx: ToolContext, args: dict[str, Any]) -> tuple[str, bool]:
    raw_cmd = args.get("command", "").strip()
    decision = parse_command(raw_cmd)
    if decision.argv is None:
        return decision.reason or "Refused: command is not permitted", True
    timeout = min(int(args.get("timeout", ctx.timeout)), 600)
    try:
        proc = run_isolated(
            decision.argv,
            workdir=ctx.workdir,
            timeout=timeout,
            env=_safe_env(),
            write_paths=tuple((ctx.workdir / root).resolve() for root in ctx.writable_paths),
        )
    except SandboxUnavailableError as error:
        return str(error), True
    except FileNotFoundError:
        return f"Command not found: {decision.argv[0]}", True
    except subprocess.TimeoutExpired as e:
        stdout = e.stdout.decode("utf-8", errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        stderr = e.stderr.decode("utf-8", errors="replace") if isinstance(e.stderr, bytes) else (e.stderr or "")
        out = stdout + stderr
        return f"[TIMEOUT after {timeout}s]\n{_truncate(out)}", True
    body = f"[exit {proc.returncode}]\n"
    if proc.stdout:
        body += f"--- stdout ---\n{proc.stdout}"
    if proc.stderr:
        body += f"\n--- stderr ---\n{proc.stderr}"
    return _truncate(body), proc.returncode != 0


def _do_read(ctx: ToolContext, args: dict[str, Any]) -> tuple[str, bool]:
    p = _resolve(ctx, args["path"])
    if not _under_workdir(ctx, p):
        return f"Refused: {p} is outside workdir {ctx.workdir}", True
    if not p.exists():
        return f"Not found: {p}", True
    if p.is_dir():
        return f"Is a directory: {p}", True
    return _truncate(p.read_text(errors="replace")), False


def _do_write(ctx: ToolContext, args: dict[str, Any]) -> tuple[str, bool]:
    p = _resolve(ctx, args["path"])
    if not _under_write_scope(ctx, p):
        return f"Refused: {p} is outside the writable scope for {ctx.workdir}", True
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(args["content"])
    tmp.replace(p)
    return f"Wrote {len(args['content'])} chars to {p}", False


def _do_edit(ctx: ToolContext, args: dict[str, Any]) -> tuple[str, bool]:
    p = _resolve(ctx, args["path"])
    if not _under_write_scope(ctx, p):
        return f"Refused: {p} is outside the writable scope for {ctx.workdir}", True
    if not p.exists():
        return f"Not found: {p}", True
    text = p.read_text()
    old = args["old_string"]
    new = args["new_string"]
    replace_all = bool(args.get("replace_all", False))
    if old not in text:
        return f"old_string not found in {p}", True
    if not replace_all and text.count(old) > 1:
        return f"old_string occurs {text.count(old)} times in {p}; pass replace_all=true or expand context", True
    updated = text.replace(old, new) if replace_all else text.replace(old, new, 1)
    tmp = p.with_suffix(p.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(updated)
    tmp.replace(p)
    return f"Edited {p}", False


def _do_list(ctx: ToolContext, args: dict[str, Any]) -> tuple[str, bool]:
    p = _resolve(ctx, args["path"])
    if not _under_workdir(ctx, p):
        return f"Refused: {p} is outside workdir {ctx.workdir}", True
    if not p.exists():
        return f"Not found: {p}", True
    if not p.is_dir():
        return f"Not a directory: {p}", True
    entries = []
    for child in sorted(p.iterdir()):
        entries.append(child.name + ("/" if child.is_dir() else ""))
    return "\n".join(entries) or "(empty)", False

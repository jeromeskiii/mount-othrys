from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from .sandbox import SandboxUnavailableError, run_isolated, safe_env

_TOOL_EVENT_PREFIX = "\x1eOTHRYS_TOOL_EVENT:"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run one argv through the Othrys OS sandbox")
    parser.add_argument("--workdir", type=Path, required=True)
    parser.add_argument("--timeout", type=int, required=True)
    parser.add_argument("--write-path", type=Path, action="append", default=[])
    parser.add_argument("--restrict-write-paths", action="store_true")
    parser.add_argument("--allow-network", action="store_true")
    parser.add_argument("--pass-env", action="append", default=[])
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        print("sandbox runner requires a command", file=sys.stderr)
        return 2

    write_paths = (args.workdir, *args.write_path)
    if args.restrict_write_paths:
        resolved_workdir = args.workdir.resolve()
        resolved_paths: list[Path] = []
        for path in args.write_path:
            if path.is_absolute() or ".." in path.parts:
                print(f"Refused: unsafe worker write path: {path}", file=sys.stderr)
                return 2
            resolved = (resolved_workdir / path).resolve()
            try:
                resolved.relative_to(resolved_workdir)
            except ValueError:
                print(f"Refused: worker write path escapes its workdir: {path}", file=sys.stderr)
                return 2
            resolved.mkdir(parents=True, exist_ok=True)
            resolved_paths.append(resolved)
        write_paths = tuple(resolved_paths)

    try:
        child_env = safe_env(allowed_extra=args.pass_env)
        stream_tool_events = child_env.get("OTHRYS_EVENT_STREAM") == "1"

        def forward_tool_event(line: str) -> None:
            if stream_tool_events and line.startswith(_TOOL_EVENT_PREFIX):
                sys.stderr.write(line)
                sys.stderr.flush()

        result = run_isolated(
            tuple(command),
            workdir=args.workdir,
            timeout=args.timeout,
            env=child_env,
            write_paths=write_paths,
            allow_network=args.allow_network,
            on_stderr_line=forward_tool_event if stream_tool_events else None,
        )
    except SandboxUnavailableError as error:
        print(str(error), file=sys.stderr)
        return 125
    except FileNotFoundError:
        print(f"Command not found: {command[0]}", file=sys.stderr)
        return 127
    except subprocess.TimeoutExpired:
        print(f"Command timed out after {args.timeout}s", file=sys.stderr)
        return 124

    if result.stdout:
        sys.stdout.write(result.stdout)
    if result.stderr:
        if stream_tool_events:
            normal_stderr = [
                line for line in result.stderr.split("\n")
                if not line.startswith(_TOOL_EVENT_PREFIX)
            ]
            sys.stderr.write("\n".join(normal_stderr))
        else:
            sys.stderr.write(result.stderr)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())

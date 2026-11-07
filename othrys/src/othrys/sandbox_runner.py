from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from .sandbox import SandboxUnavailableError, run_isolated, safe_env


def main() -> int:
    parser = argparse.ArgumentParser(description="Run one argv through the Othrys OS sandbox")
    parser.add_argument("--workdir", type=Path, required=True)
    parser.add_argument("--timeout", type=int, required=True)
    parser.add_argument("--write-path", type=Path, action="append", default=[])
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        print("sandbox runner requires a command", file=sys.stderr)
        return 2

    try:
        result = run_isolated(
            tuple(command),
            workdir=args.workdir,
            timeout=args.timeout,
            env=safe_env(),
            write_paths=(args.workdir, *args.write_path),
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
        sys.stderr.write(result.stderr)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())

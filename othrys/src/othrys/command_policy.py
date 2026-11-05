from __future__ import annotations

import re
import shlex
from dataclasses import dataclass
from typing import Final


_SHELL_SYNTAX: Final = frozenset("|;&><$\n\r")
_ALLOWED_EXECUTABLES: Final = frozenset({
    "cargo", "cat", "git", "ls", "make", "mypy", "npm", "pnpm", "pytest", "python", "python3", "rg", "ruff", "tsc", "uv", "vitest",
})
_READ_ONLY_GIT_COMMANDS: Final = frozenset({"blame", "branch", "diff", "grep", "log", "ls-files", "rev-parse", "show", "status"})
_GIT_MUTATING_FLAGS: Final = frozenset({
    "--copy", "--create-reflog", "--delete", "--edit-description", "--set-branch-description",
    "--set-upstream-to", "--track", "--unset-upstream",
    "--output", "--ext-diff", "--no-ext-diff", "--textconv",
})
_NPM_SCRIPTS: Final = frozenset({"build", "lint", "test", "typecheck"})
_MAKE_TARGETS: Final = frozenset({"build", "check", "test", "typecheck"})
_PYTHON_MODULES: Final = frozenset({"mypy", "py_compile", "pytest"})
_CARGO_COMMANDS: Final = frozenset({"build", "check", "clippy", "test"})
_CARGO_SAFE_FLAGS: Final = frozenset({
    "--all", "--all-features", "--all-targets", "--benches", "--bins", "--examples",
    "--frozen", "--future-incompat-report", "--lib", "--locked", "--no-default-features",
    "--offline", "--quiet", "--release", "--tests", "--verbose", "--workspace",
    "-q", "-v",
})
_CARGO_PARAM_FLAGS: Final = frozenset({"--bench", "--bin", "--example", "--package", "--test", "-p"})
_SAFE_IDENTIFIER: Final = re.compile(r"^[a-zA-Z0-9_-]+$")


def _is_safe_cargo_arg(arg: str, prev: str) -> bool:
    if prev in _CARGO_PARAM_FLAGS:
        return bool(_SAFE_IDENTIFIER.match(arg))
    if arg in _CARGO_SAFE_FLAGS or arg == "--" or _SAFE_IDENTIFIER.match(arg):
        return True
    for param in _CARGO_PARAM_FLAGS:
        if arg.startswith(f"{param}="):
            return bool(_SAFE_IDENTIFIER.match(arg[len(param) + 1:]))
    return False


@dataclass(frozen=True, slots=True)
class CommandDecision:
    argv: tuple[str, ...] | None
    reason: str | None


def parse_command(raw_command: str) -> CommandDecision:
    """Parse a model-issued command into a permitted shell-free argv."""
    command = raw_command.strip()
    if not command:
        return CommandDecision(None, "Refused: empty command")
    if any(char in command for char in _SHELL_SYNTAX):
        return CommandDecision(None, "Refused: shell syntax is not permitted")
    try:
        argv = tuple(shlex.split(command))
    except ValueError as error:
        return CommandDecision(None, f"Refused: invalid command syntax: {error}")
    if not argv:
        return CommandDecision(None, "Refused: empty command")
    if argv[0] not in _ALLOWED_EXECUTABLES:
        return CommandDecision(None, f"Refused: executable is not permitted: {argv[0]}")
    if any(_is_outside_workdir(argument) for argument in argv[1:]):
        return CommandDecision(None, "Refused: paths outside the working directory are not permitted")
    reason = _command_reason(argv)
    if reason is not None:
        return CommandDecision(None, reason)
    return CommandDecision(argv, None)


def _is_outside_workdir(argument: str) -> bool:
    candidates = [argument]
    if "=" in argument:
        candidates.append(argument.split("=", 1)[1])
    return any(
        candidate.startswith("/")
        or candidate.startswith("~")
        or candidate == ".."
        or candidate.startswith("../")
        or "/../" in candidate
        for candidate in candidates
    )


def _command_reason(argv: tuple[str, ...]) -> str | None:
    executable, *arguments = argv
    if executable == "git":
        if not arguments or arguments[0] not in _READ_ONLY_GIT_COMMANDS:
            return "Refused: git command is not read-only"
        if any(
            argument in _GIT_MUTATING_FLAGS
            or argument.startswith("--output=")
            or argument.startswith(("-d", "-D", "-m", "-M", "-c", "-C"))
            for argument in arguments[1:]
        ):
            return "Refused: git command contains a mutating or unsafe option"
    if executable in {"npm", "pnpm"}:
        if not arguments or arguments[0] == "test":
            return None
        if len(arguments) < 2 or arguments[0] != "run" or arguments[1] not in _NPM_SCRIPTS:
            return f"Refused: {executable} command is not an approved validation script"
    if executable == "cargo":
        if not arguments or arguments[0] not in _CARGO_COMMANDS:
            return "Refused: cargo command is not an approved validation command"
        prev = ""
        for arg in arguments[1:]:
            if not _is_safe_cargo_arg(arg, prev):
                return "Refused: cargo command contains an unapproved option or target"
            prev = arg
    if executable == "uv":
        if len(arguments) < 2 or arguments[0] not in {"run", "venv"}:
            return "Refused: uv command is not an approved runner invocation"
    if executable == "make":
        if len(arguments) != 1 or arguments[0] not in _MAKE_TARGETS:
            return "Refused: make command is not an approved validation target"
    if executable in {"python", "python3"}:
        if arguments == ["--version"]:
            return None
        if len(arguments) < 2 or arguments[0] != "-m" or arguments[1] not in _PYTHON_MODULES:
            return "Refused: Python command is not an approved module invocation"
    return None

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
import pytest

from othrys.config import DEFAULT_MODEL, DEFAULT_TIMEOUT
from othrys.types import LLMConfig, AgentRunResult, ToolCallRecord
from othrys.tools import (
    ToolContext,
    _truncate,
    _resolve,
    _under_workdir,
    _safe_env,
    tool_specs,
    make_dispatcher,
)
from othrys.command_policy import parse_command
from othrys.sandbox import SANDBOX_ACTIVE_ENV_VAR, _seatbelt_profile, run_isolated, safe_env
from othrys.cli_helpers import print_obj, handle_cli_errors, add_common_args
import argparse


def test_truncate():
    short = "hello world"
    assert _truncate(short, 100) == short

    long_str = "a" * 100
    res = _truncate(long_str, 20)
    assert "[... 80 chars truncated ...]" in res


def test_path_resolution_and_traversal_guard(tmp_path: Path):
    ctx = ToolContext(workdir=tmp_path)
    p = _resolve(ctx, "sub/file.txt")
    assert p == (tmp_path / "sub" / "file.txt").resolve()
    assert _under_workdir(ctx, p) is True

    outside = tmp_path.parent / "outside.txt"
    assert _under_workdir(ctx, outside) is False


def test_safe_env_requires_explicit_secret_allowlist() -> None:
    source = {
        "PATH": "/bin",
        "OPENAI_API_KEY": "secret",
        "TALOS_SESSION": "session",
        "UNRELATED_SECRET": "hidden",
    }

    assert safe_env(source) == {"PATH": "/bin"}
    assert safe_env(source, allowed_extra={"TALOS_SESSION"}) == {
        "PATH": "/bin",
        "TALOS_SESSION": "session",
    }


def test_bwrap_unavailable_raises(tmp_path: Path, monkeypatch) -> None:
    from othrys.sandbox import _run_bwrap_isolated, SandboxUnavailableError
    monkeypatch.setattr("shutil.which", lambda cmd: None)
    with pytest.raises(SandboxUnavailableError, match="bubblewrap"):
        _run_bwrap_isolated(["echo", "hi"], workdir=tmp_path, timeout=5)


def test_seatbelt_profile_has_narrow_process_and_filesystem_rules(tmp_path: Path) -> None:
    profile = _seatbelt_profile(tmp_path, (Path("/usr/bin/python3"),))

    assert "(allow process*)" not in profile
    assert "(allow mach-lookup)" not in profile
    # Reads are an allowlist: no bare file-read grant, and the workdir is one
    # of the allowed roots.
    assert "(allow file-read*)" not in profile
    assert f'(subpath "{tmp_path.resolve()}")' in profile
    assert '(literal "/")' in profile
    assert "(deny file-read* (subpath" in profile
    assert '(literal "/dev/null")' in profile


def test_tool_specs():
    specs = tool_specs()
    names = {s["name"] for s in specs}
    assert "bash" in names
    assert "read" in names
    assert "write" in names
    assert "edit" in names
    assert "list_dir" in names


def test_tool_specs_and_dispatcher_enforce_allowed_tools(tmp_path: Path):
    ctx = ToolContext(workdir=tmp_path, allowed_tools=frozenset({"read", "list_dir"}))

    assert {spec["name"] for spec in tool_specs(ctx)} == {"read", "list_dir"}
    output, is_error = make_dispatcher(ctx)("write", {"path": "blocked.txt", "content": "no"})

    assert is_error
    assert output == "Refused: tool not permitted: write"
    assert not (tmp_path / "blocked.txt").exists()


def test_tool_dispatcher_enforces_writable_roots(tmp_path: Path):
    ctx = ToolContext(workdir=tmp_path, writable_paths=(".sisyphus",))
    dispatch = make_dispatcher(ctx)

    output, is_error = dispatch("write", {"path": ".sisyphus/plan.md", "content": "plan"})
    assert not is_error
    assert (tmp_path / ".sisyphus" / "plan.md").read_text() == "plan"

    output, is_error = dispatch("write", {"path": "source.py", "content": "blocked"})
    assert is_error
    assert "writable scope" in output
    assert not (tmp_path / "source.py").exists()


def test_tool_dispatcher(tmp_path: Path):
    ctx = ToolContext(workdir=tmp_path)
    dispatch = make_dispatcher(ctx)

    # 1. Write tool
    out, is_err = dispatch("write", {"path": "test.txt", "content": "line1\nline2\n"})
    assert not is_err
    assert (tmp_path / "test.txt").exists()

    # 2. Read tool
    out, is_err = dispatch("read", {"path": "test.txt"})
    assert not is_err
    assert out == "line1\nline2\n"

    # 3. Edit tool
    out, is_err = dispatch("edit", {"path": "test.txt", "old_string": "line1", "new_string": "alpha"})
    assert not is_err
    assert (tmp_path / "test.txt").read_text() == "alpha\nline2\n"

    # 4. List tool
    out, is_err = dispatch("list_dir", {"path": "."})
    assert not is_err
    assert "test.txt" in out

    # 5. Outside directory write refusal
    out, is_err = dispatch("write", {"path": "../secret.txt", "content": "bad"})
    assert is_err
    assert "Refused" in out

    # 5b. Outside directory list refusal
    out, is_err = dispatch("list_dir", {"path": ".."})
    assert is_err
    assert "Refused" in out

    # 6. Bash tool runs an approved command without a shell. Linux isolates
    # through bubblewrap when it is installed, so the refusal only applies to
    # a host without any backend.
    out, is_err = dispatch("bash", {"command": "python3 --version"})
    if sys.platform == "darwin" or shutil.which("bwrap"):
        assert not is_err
        assert "Python" in out
    else:
        assert is_err
        assert "bubblewrap" in out or "SandboxUnavailableError" in out

    # 7. Unknown tool
    out, is_err = dispatch("unknown_tool", {})
    assert is_err
    assert "Unknown tool" in out


def test_command_policy_rejects_shell_syntax_and_path_traversal() -> None:
    # Given model-issued command strings that require a shell or escape the workdir
    # When they cross the command boundary
    # Then the policy rejects them before execution.
    assert parse_command("pytest && rm -rf /").reason is not None
    assert parse_command("pytest tests/../outside").reason is not None
    assert parse_command("python3 -c 'import os'").reason is not None


def test_command_policy_accepts_test_and_read_only_git_commands() -> None:
    # Given approved validation and inspection commands
    # When they cross the command boundary
    # Then the policy returns argv suitable for shell-free execution.
    assert parse_command("pytest tests -q").argv == ("pytest", "tests", "-q")
    assert parse_command("git status --short").argv == ("git", "status", "--short")


def test_command_policy_rejects_mutating_git_flags_and_path_options() -> None:
    assert parse_command("git branch -D main").reason is not None
    assert parse_command("git diff --output=/tmp/review.txt").reason is not None
    assert parse_command("git status --git-dir=/tmp/outside").reason is not None


def test_command_policy_refuses_options_that_name_a_program() -> None:
    # rg --pre runs its argument for every file read and --hostname-bin runs its
    # argument to resolve the hostname, so an allowlisted read-only search
    # becomes arbitrary execution. rg also accepts the long form with one dash.
    for command in (
        "rg --pre sh target .",
        "rg --pre=cat target .",
        "rg -pre=cat target .",
        "rg --hostname-bin=sh target .",
        "rg --pre-glob '*' target .",
    ):
        decision = parse_command(command)
        assert decision.argv is None, command
        assert decision.reason is not None and "runs another program" in decision.reason

    # A different option that merely shares the prefix stays allowed.
    assert parse_command("rg --prebuilt target .").argv is not None


def test_command_policy_restricts_uv_run_to_approved_programs() -> None:
    assert parse_command("uv run sh").reason is not None
    assert parse_command("uv run python -c 'import os'").reason is not None
    assert parse_command("uv run --package evil sh").reason is not None
    assert parse_command("uv run").reason is not None

    assert parse_command("uv run pytest tests -q").argv is not None
    assert parse_command("uv run python -m pytest tests").argv is not None


def test_command_policy_does_not_treat_git_branch_as_read_only() -> None:
    # git branch NAME creates a branch and -u rewrites the configuration.
    assert parse_command("git branch evilbranch").reason is not None
    assert parse_command("git branch -u origin/main x").reason is not None
    assert parse_command("git log --oneline -5").argv is not None


def test_active_sandbox_reexecs_without_a_nested_sandbox(tmp_path: Path) -> None:
    result = run_isolated(
        (sys.executable, "-c", "print('already isolated')"),
        workdir=tmp_path,
        timeout=10,
        env={SANDBOX_ACTIVE_ENV_VAR: "1"},
    )

    assert result.returncode == 0
    assert result.stdout == "already isolated\n"


@pytest.mark.skipif(sys.platform != "darwin" or shutil.which("sandbox-exec") is None, reason="requires macOS Seatbelt")
def test_sandboxed_child_reexecs_nested_command_without_seatbelt(tmp_path: Path) -> None:
    source_root = Path(__file__).parents[1] / "src"
    nested = (
        "import sys\n"
        "from pathlib import Path\n"
        "from othrys.sandbox import run_isolated\n"
        f"result = run_isolated((sys.executable, '-c', \"print('nested ok')\"), "
        f"workdir=Path({str(tmp_path)!r}), timeout=10)\n"
        "print(result.stdout, end='')\n"
    )

    result = run_isolated(
        (sys.executable, "-c", nested),
        workdir=tmp_path,
        timeout=10,
        env={
            "PYTHONPATH": str(source_root),
            "HOME": os.environ["HOME"],
            "PATH": os.environ["PATH"],
        },
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout == "nested ok\n"


@pytest.mark.skipif(sys.platform != "darwin" or shutil.which("sandbox-exec") is None, reason="requires macOS Seatbelt")
def test_isolated_command_can_write_only_inside_workdir(tmp_path: Path) -> None:
    allowed = tmp_path / "allowed.txt"
    blocked = tmp_path.parent / "blocked.txt"

    allowed_result = run_isolated(
        (sys.executable, "-c", f"from pathlib import Path; Path({str(allowed)!r}).write_text('ok')"),
        workdir=tmp_path,
        timeout=10,
    )
    blocked_result = run_isolated(
        (sys.executable, "-c", f"from pathlib import Path; Path({str(blocked)!r}).write_text('blocked')"),
        workdir=tmp_path,
        timeout=10,
    )

    assert allowed_result.returncode == 0
    assert allowed.read_text() == "ok"
    assert blocked_result.returncode != 0
    assert not blocked.exists()
    assert "Operation not permitted" in blocked_result.stderr


@pytest.mark.skipif(sys.platform != "darwin" or shutil.which("sandbox-exec") is None, reason="requires macOS Seatbelt")
def test_isolated_command_cannot_open_network_connection(tmp_path: Path) -> None:
    result = run_isolated(
        (
            sys.executable,
            "-c",
            "import socket; socket.create_connection(('127.0.0.1', 9), timeout=1)",
        ),
        workdir=tmp_path,
        timeout=10,
    )

    assert result.returncode != 0
    assert "Operation not permitted" in result.stderr


def test_bash_dispatcher_uses_isolated_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    def fake_run(argv: tuple[str, ...], **kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append({"argv": argv, **kwargs})
        return subprocess.CompletedProcess(argv, 0, "Python 3\n", "")

    monkeypatch.setattr("othrys.tools.run_isolated", fake_run)

    output, is_error = make_dispatcher(ToolContext(workdir=tmp_path))("bash", {"command": "python3 --version"})

    assert not is_error
    assert "Python 3" in output
    assert calls[0]["argv"] == ("python3", "--version")
    assert calls[0]["write_paths"] == (tmp_path.resolve(),)


def test_cli_helpers(capsys):
    data = {"status": "ok", "count": 42}
    print_obj(data, as_json=True)
    captured = capsys.readouterr()
    parsed = json.loads(captured.out)
    assert parsed["status"] == "ok"

    parser = argparse.ArgumentParser()
    add_common_args(parser)
    args = parser.parse_args(["--json", "--workdir", "/tmp"])
    assert args.json is True
    assert args.workdir == "/tmp"

    @handle_cli_errors
    def failing_fn():
        raise FileNotFoundError("missing file")

    exit_code = failing_fn()
    assert exit_code == 1

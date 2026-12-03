"""D-3 regression coverage: the engine's tool grant is honoured by the worker.

Before this suite a Titan's permission model was declared in TypeScript and
never enforced here. The engine now pins ``OTHRYS_ALLOWED_TOOLS`` on every
spawn; these tests pin the two properties that make that meaningful — the grant
can only narrow a package default, and a malformed grant fails loudly instead of
silently falling back to "everything".
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from othrys.tools import (
    ALL_TOOLS,
    ALLOWED_TOOLS_ENV_VAR,
    WRITABLE_PATHS_ENV_VAR,
    ToolContext,
    make_dispatcher,
    narrow_by_env,
    tool_specs,
    writable_roots_from_env,
)


def _set_grant(monkeypatch: pytest.MonkeyPatch, value: str | None) -> None:
    if value is None:
        monkeypatch.delenv(ALLOWED_TOOLS_ENV_VAR, raising=False)
    else:
        monkeypatch.setenv(ALLOWED_TOOLS_ENV_VAR, value)


def test_unset_grant_leaves_the_package_default_untouched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_grant(monkeypatch, None)
    assert narrow_by_env(ALL_TOOLS) == ALL_TOOLS


def test_blank_grant_explicitly_denies_all_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_grant(monkeypatch, "   ")
    assert narrow_by_env(ALL_TOOLS) == frozenset()


def test_blank_grant_reaches_dispatcher_as_no_tools(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_grant(monkeypatch, "")
    context = ToolContext.from_env(tmp_path)
    output, is_error = make_dispatcher(context)("write", {
        "path": "should-not-exist.txt",
        "content": "denied",
    })

    assert context.allowed_tools == frozenset()
    assert tool_specs(context) == []
    assert is_error
    assert "tool not permitted" in output
    assert not (tmp_path / "should-not-exist.txt").exists()


def test_dispatcher_emits_tool_events_only_when_engine_requests_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("OTHRYS_EVENT_STREAM", raising=False)
    dispatcher = make_dispatcher(ToolContext(workdir=tmp_path))
    output, is_error = dispatcher("list_dir", {"path": "."})
    assert not is_error
    assert output
    assert capsys.readouterr().err == ""

    monkeypatch.setenv("OTHRYS_EVENT_STREAM", "1")
    output, is_error = dispatcher("list_dir", {"path": "."})
    events = [
        line.removeprefix("\x1eOTHRYS_TOOL_EVENT:")
        for line in capsys.readouterr().err.split("\n")
        if line
    ]

    assert not is_error
    assert output
    assert [json.loads(event) for event in events] == [
        {"type": "tool:start", "tool": "list_dir", "input": {"path": "."}},
        {
            "type": "tool:complete",
            "tool": "list_dir",
            "success": True,
            "output": output[:300],
        },
    ]


def test_grant_narrows_the_package_default(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_grant(monkeypatch, "read,list_dir")
    assert narrow_by_env(ALL_TOOLS) == frozenset({"read", "list_dir"})


def test_grant_can_never_widen_the_package_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A read-only package stays read-only even if asked for everything."""
    _set_grant(monkeypatch, ",".join(sorted(ALL_TOOLS)))
    read_only = frozenset({"read", "list_dir"})
    assert narrow_by_env(read_only) == read_only
    assert "bash" not in narrow_by_env(read_only)
    assert "write" not in narrow_by_env(read_only)


def test_surrounding_whitespace_is_tolerated(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_grant(monkeypatch, " read , list_dir ")
    assert narrow_by_env(ALL_TOOLS) == frozenset({"read", "list_dir"})


def test_unknown_tool_names_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    """Silently ignoring a bad name would restore full access by accident."""
    _set_grant(monkeypatch, "read,teleport")
    with pytest.raises(ValueError, match="do not exist"):
        narrow_by_env(ALL_TOOLS)


def test_from_env_propagates_the_grant(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_grant(monkeypatch, "read,list_dir")
    ctx = ToolContext.from_env(tmp_path)
    assert ctx.allowed_tools == frozenset({"read", "list_dir"})
    assert ctx.workdir == tmp_path


def test_from_env_preserves_the_timeout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_grant(monkeypatch, None)
    ctx = ToolContext.from_env(tmp_path, timeout=45)
    assert ctx.timeout == 45


def test_advertised_specs_match_the_narrowed_grant(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The model must never be offered a tool the dispatcher would refuse."""
    _set_grant(monkeypatch, "read,list_dir")
    names = {spec["name"] for spec in tool_specs(ToolContext.from_env(tmp_path))}
    assert names == {"read", "list_dir"}
    assert "bash" not in names
    assert "write" not in names


def test_unset_writable_paths_keep_the_direct_cli_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(WRITABLE_PATHS_ENV_VAR, raising=False)
    assert writable_roots_from_env(tmp_path) == (".",)


def test_blank_writable_paths_is_explicitly_read_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(WRITABLE_PATHS_ENV_VAR, "")
    _set_grant(monkeypatch, None)

    assert writable_roots_from_env(tmp_path) == ()
    context = ToolContext.from_env(tmp_path)
    assert context.writable_paths == ()
    output, is_error = make_dispatcher(context)("write", {
        "path": "should-not-exist.txt",
        "content": "denied",
    })

    assert is_error
    assert "outside the writable scope" in output
    assert not (tmp_path / "should-not-exist.txt").exists()


def test_explicit_writable_roots_are_preserved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(WRITABLE_PATHS_ENV_VAR, " .sisyphus , .cache ")

    assert writable_roots_from_env(tmp_path) == (".sisyphus", ".cache")


def test_unsafe_writable_roots_are_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(WRITABLE_PATHS_ENV_VAR, "/tmp/outside")
    with pytest.raises(ValueError, match="unsafe path"):
        writable_roots_from_env(tmp_path)

    monkeypatch.setenv(WRITABLE_PATHS_ENV_VAR, "../outside")
    with pytest.raises(ValueError, match="unsafe path"):
        writable_roots_from_env(tmp_path)

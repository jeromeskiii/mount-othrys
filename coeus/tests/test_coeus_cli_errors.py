import pytest

from coeus import cli


def _boom(_args: object) -> int:
    raise ValueError("boom")


def test_unexpected_errors_are_reported_without_a_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(cli, "cmd_list", _boom)

    assert cli.main(["--json", "list"]) == 1

    captured = capsys.readouterr()
    assert "Traceback" not in captured.out
    assert "Traceback" not in captured.err
    assert "Error: ValueError: boom" in captured.err

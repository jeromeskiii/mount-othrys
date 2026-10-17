import sys

import pytest

from iapetus import cli


def _boom(_args: object) -> None:
    raise ValueError("boom")


def test_unexpected_errors_are_reported_without_a_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(cli, "cmd_analyze", _boom)
    monkeypatch.setattr(sys, "argv", ["iapetus", "--json", "analyze"])

    with pytest.raises(SystemExit) as excinfo:
        cli.main()

    assert excinfo.value.code == 1
    captured = capsys.readouterr()
    assert "Traceback" not in captured.out
    assert "Traceback" not in captured.err
    assert '"error": "ValueError: boom"' in captured.out

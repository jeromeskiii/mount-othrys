from __future__ import annotations

import argparse
from types import SimpleNamespace
from pathlib import Path

from iapetus import cli
from iapetus.prompts import DEEP_EXECUTION_SYSTEM, RISK_ANALYSIS_SYSTEM


class FakeLLM:
    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []

    def run_agent(self, **kwargs: object) -> SimpleNamespace:
        self.calls.append(kwargs)
        return SimpleNamespace(final_text="DONE: inspected repository", iterations=1)


def test_analyze_uses_read_only_repository_tools(tmp_path: Path, monkeypatch) -> None:
    llm = FakeLLM()
    monkeypatch.setattr(cli, "_llm", lambda _args: llm)
    args = argparse.Namespace(
        workdir=str(tmp_path),
        root=str(tmp_path),
        objective="Assess the service",
        prompt=None,
        boulder=None,
        task=None,
        max_tokens=1000,
        model="test-model",
        json=True,
        out=None,
    )

    cli.cmd_analyze(args)

    assert len(llm.calls) == 1
    tools = llm.calls[0]["tools"]
    assert isinstance(tools, list)
    assert {tool["name"] for tool in tools} == {"bash", "read", "list_dir"}


def test_assess_uses_read_only_repository_tools(tmp_path: Path, monkeypatch) -> None:
    llm = FakeLLM()
    plan = tmp_path / "plan.md"
    plan.write_text("# Plan\n")
    monkeypatch.setattr(cli, "_llm", lambda _args: llm)
    args = argparse.Namespace(
        workdir=str(tmp_path),
        root=str(tmp_path),
        plan=str(plan),
        max_tokens=1000,
        model="test-model",
        json=True,
    )

    cli.cmd_assess(args)

    tools = llm.calls[0]["tools"]
    assert isinstance(tools, list)
    assert {tool["name"] for tool in tools} == {"bash", "read", "list_dir"}


def test_execution_prompt_is_not_the_read_only_analysis_prompt() -> None:
    assert DEEP_EXECUTION_SYSTEM != RISK_ANALYSIS_SYSTEM
    assert "make only scoped changes" in DEEP_EXECUTION_SYSTEM
    assert "Do not write or edit repository code" in RISK_ANALYSIS_SYSTEM

"""The completion budget that reaches the provider.

An explicit `max_tokens` argument must never raise the budget past what the
provider accepts. When it could, the OpenAI provider answered HTTP 400
("max_tokens is too large") and every Iapetus run failed.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import othrys.llm as llm_module
from othrys.llm import OPENAI_MAX_OUTPUT_TOKENS, BaseLLM
from othrys.types import LLMConfig


class FakeCompletions:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []

    def create(self, **request: Any) -> Any:
        self.requests.append(request)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(content="pong", tool_calls=[]),
                    finish_reason="stop",
                )
            ]
        )


def _fake_client(completions: FakeCompletions) -> Any:
    return SimpleNamespace(chat=SimpleNamespace(completions=completions))


def test_explicit_max_tokens_cannot_raise_the_openai_ceiling(monkeypatch) -> None:
    """Iapetus passes 48_000; the provider accepts 16_384. The request must be clamped."""
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")
    completions = FakeCompletions()
    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=lambda **_: _fake_client(completions)))

    llm = BaseLLM(LLMConfig(provider="openai", model="gpt-test", max_tokens=64_000))

    llm.call("system", [{"role": "user", "content": "ping"}], max_tokens=48_000)

    assert completions.requests[0]["max_tokens"] == OPENAI_MAX_OUTPUT_TOKENS
    assert completions.requests[0]["max_tokens"] <= 16_384


def test_explicit_max_tokens_may_lower_the_budget(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")
    completions = FakeCompletions()
    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=lambda **_: _fake_client(completions)))

    llm = BaseLLM(LLMConfig(provider="openai", model="gpt-test", max_tokens=64_000))

    llm.call("system", [{"role": "user", "content": "ping"}], max_tokens=512)

    assert completions.requests[0]["max_tokens"] == 512


def test_the_agent_loop_clamps_too(monkeypatch) -> None:
    """The tool-calling path sends the same budget and must be clamped the same way."""
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")
    completions = FakeCompletions()
    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=lambda **_: _fake_client(completions)))

    llm = BaseLLM(LLMConfig(provider="openai", model="gpt-test", max_tokens=64_000))

    llm.run_agent(
        system="system",
        user_prompt="inspect",
        tools=[],
        tool_dispatch=lambda name, args: ("", False),
        max_tokens=48_000,
    )

    assert completions.requests[0]["max_tokens"] == OPENAI_MAX_OUTPUT_TOKENS

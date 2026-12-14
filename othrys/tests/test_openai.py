from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import othrys.llm as llm_module
from othrys.llm import BaseLLM
from othrys.types import LLMConfig


class FakeCompletions:
    def __init__(self, responses: list[Any]) -> None:
        self.responses = iter(responses)
        self.requests: list[dict[str, Any]] = []

    def create(self, **request: Any) -> Any:
        self.requests.append(request)
        return next(self.responses)


def fake_client(completions: FakeCompletions) -> Any:
    return SimpleNamespace(chat=SimpleNamespace(completions=completions))


def test_openai_provider_completes_without_anthropic(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")
    completions = FakeCompletions(
        [SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="pong"), finish_reason="stop")])]
    )
    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=lambda **_: fake_client(completions)))

    llm = BaseLLM(LLMConfig(provider="openai", model="gpt-test"))

    assert llm.call("system", [{"role": "user", "content": "ping"}]) == "pong"
    assert completions.requests[0]["model"] == "gpt-test"
    assert completions.requests[0]["messages"][0]["role"] == "system"

def test_martllm_uses_its_own_key_endpoint_and_openai_tool_loop(monkeypatch) -> None:
    monkeypatch.setenv("MARTLLM_API_KEY", "test-martllm-key")
    monkeypatch.setenv("OPENAI_API_KEY", "unrelated-key")
    options: list[dict[str, Any]] = []
    completions = FakeCompletions(
        [SimpleNamespace(choices=[SimpleNamespace(
            message=SimpleNamespace(content="pong", tool_calls=[]), finish_reason="stop",
        )])]
    )

    def client(**kwargs: Any) -> Any:
        options.append(kwargs)
        return fake_client(completions)

    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=client))
    llm = BaseLLM(LLMConfig(provider="martllm", model="vendor/model"))
    result = llm.run_agent("system", "ping", [], lambda *_: ("unused", False))
    assert options[0]["api_key"] == "test-martllm-key"
    assert options[0]["base_url"] == "https://api.martllm.com/v1"
    assert completions.requests[0]["model"] == "vendor/model"
    assert result.final_text == "pong"

def test_martllm_refuses_missing_key(monkeypatch) -> None:
    import pytest

    monkeypatch.delenv("MARTLLM_API_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "unrelated-key")
    with pytest.raises(RuntimeError, match="MARTLLM_API_KEY not set"):
        BaseLLM(LLMConfig(provider="martllm", model="vendor/model"))

def test_martllm_refuses_unnamespaced_default_model(monkeypatch) -> None:
    import pytest

    monkeypatch.setenv("MARTLLM_API_KEY", "test-martllm-key")
    with pytest.raises(RuntimeError, match="explicit vendor/model ID"):
        BaseLLM(LLMConfig(provider="martllm", model="gpt-4o-mini"))


def test_openai_provider_preserves_governed_tool_dispatch(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")
    tool_call = SimpleNamespace(
        id="call_1",
        function=SimpleNamespace(name="read", arguments='{"path":"README.md"}'),
    )
    completions = FakeCompletions(
        [
            SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(content=None, tool_calls=[tool_call]),
                        finish_reason="tool_calls",
                    )
                ]
            ),
            SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(content="complete", tool_calls=[]),
                        finish_reason="stop",
                    )
                ]
            ),
        ]
    )
    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=lambda **_: fake_client(completions)))
    dispatched: list[tuple[str, dict]] = []

    def dispatch(name: str, args: dict) -> tuple[str, bool]:
        dispatched.append((name, args))
        return "file contents", False

    result = BaseLLM(LLMConfig(provider="openai", model="gpt-test")).run_agent(
        system="system",
        user_prompt="inspect",
        tools=[
            {
                "name": "read",
                "description": "Read a file",
                "input_schema": {"type": "object", "properties": {"path": {"type": "string"}}},
            }
        ],
        tool_dispatch=dispatch,
    )

    assert result.final_text == "complete"
    assert dispatched == [("read", {"path": "README.md"})]
    assert completions.requests[0]["tools"][0]["function"]["name"] == "read"
    assert completions.requests[1]["messages"][-1]["role"] == "tool"

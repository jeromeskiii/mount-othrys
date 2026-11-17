"""The `humanizer` provider: a local llama-server instead of a hosted API.

llama.cpp serves an OpenAI-compatible API under `/v1` alongside its native
`/completion` endpoint. The provider reuses the OpenAI client and the agent
loop, changing only the endpoint, the model and the credential.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import othrys.llm as llm_module
from othrys.llm import (
    HUMANIZER_DEFAULT_MODEL,
    HUMANIZER_URL_ENV_VAR,
    BaseLLM,
)
from othrys.types import LLMConfig


class FakeCompletions:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []

    def create(self, **request: Any) -> Any:
        self.requests.append(request)
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="pong"), finish_reason="stop")]
        )


def test_humanizer_targets_the_local_server(monkeypatch) -> None:
    captured: dict[str, Any] = {}

    class FakeOpenAI:
        def __init__(self, **options: Any) -> None:
            captured.update(options)

            self.chat = SimpleNamespace(completions=FakeCompletions())

    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=FakeOpenAI))
    monkeypatch.setenv(HUMANIZER_URL_ENV_VAR, "http://127.0.0.1:9123")

    llm = BaseLLM(LLMConfig(provider="humanizer"))

    assert captured["base_url"] == "http://127.0.0.1:9123/v1"
    assert llm.config.model == HUMANIZER_DEFAULT_MODEL
    assert llm.provider_name == "humanizer"


def test_humanizer_needs_no_api_key(monkeypatch) -> None:
    """The local server has no credential, so a missing key must not be fatal."""
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    class FakeOpenAI:
        def __init__(self, **options: Any) -> None:
            self.chat = SimpleNamespace(completions=FakeCompletions())

    monkeypatch.setattr(llm_module, "openai", SimpleNamespace(OpenAI=FakeOpenAI))

    llm = BaseLLM(LLMConfig(provider="humanizer"))

    assert llm.call("system", [{"role": "user", "content": "ping"}]) == "pong"


def test_an_unknown_provider_is_still_refused(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key")

    try:
        BaseLLM(LLMConfig(provider="not-a-provider"))
    except RuntimeError as error:
        assert "Unsupported LLM provider" in str(error)
    else:
        raise AssertionError("an unknown provider must be refused")

from __future__ import annotations

import os
import json
import re
from dataclasses import replace
from importlib import import_module
from pathlib import Path
from typing import Any, Callable, cast

import anthropic

openai: Any | None = None


def _openai_client(api_key: str, timeout: int, base_url: str | None = None) -> Any:
    global openai
    if openai is None:
        openai = import_module("openai")
    options: dict[str, Any] = {"api_key": api_key, "timeout": float(timeout)}
    if base_url is not None:
        options["base_url"] = base_url
    return openai.OpenAI(**options)

from .config import DEFAULT_TIMEOUT, load_env
from .context import load_context
from .types import AgentRunResult, LLMConfig, ToolCallRecord

# Adaptive thinking ({"type": "adaptive"}) is only supported on Claude 4.6
# and later. Claude 4.5 and earlier support legacy extended thinking
# ({"type": "enabled", "budget_tokens": N}) only and reject adaptive
# thinking with HTTP 400 "adaptive thinking is not supported on this model".
_ADAPTIVE_MIN_VERSION = (4, 6)
_MIN_THINKING_BUDGET = 1024

# The OpenAI chat models this project targets (gpt-4o-mini and peers) reject a
# request whose completion budget exceeds 16384 tokens with HTTP 400. The cap
# has to cover the value that reaches the API, not only the stored config: a
# caller may pass its own `max_tokens`, and that argument must not raise the
# ceiling.
OPENAI_MAX_OUTPUT_TOKENS = 16_000

# Local llama-server used by the `humanizer` provider. llama.cpp serves an
# OpenAI-compatible API under /v1 alongside its native /completion endpoint.
HUMANIZER_URL_ENV_VAR = "OTHRYS_HUMANIZER_URL"
HUMANIZER_MODEL_ENV_VAR = "OTHRYS_HUMANIZER_MODEL"
HUMANIZER_DEFAULT_URL = "http://127.0.0.1:8080"
HUMANIZER_DEFAULT_MODEL = "local-model"
MARTLLM_BASE_URL = "https://api.martllm.com/v1"


def _model_version(model: str) -> tuple[int, int] | None:
    """Extract (major, minor) from a Claude model id.

    "claude-opus-4-5" -> (4, 5); dated ids like "claude-opus-4-5-20251101"
    -> (4, 5); "claude-opus-5" -> (5, 0). Returns None when no version
    numbers are present.
    """
    numbers = re.findall(r"\d+", model)
    if not numbers:
        return None
    major = int(numbers[0])
    minor = int(numbers[1]) if len(numbers) > 1 else 0
    return major, minor


class BaseLLM:
    def __init__(self, config: LLMConfig | None = None, timeout: int = DEFAULT_TIMEOUT) -> None:
        # MF-1: every Python Titan builds its client here, so this is the one place
        # the engine's context envelope takes effect. A Titan invoked straight
        # from a shell receives no envelope, and keeps its own defaults and
        # prompts as they were before.
        self.context = load_context()
        self.config = self.context.apply_to(config or LLMConfig())
        load_env()
        self.provider_name = (self.config.provider or os.environ.get("OTHRYS_PROVIDER", "anthropic")).lower()
        if self.provider_name not in {"anthropic", "openai", "humanizer", "martllm"}:
            raise RuntimeError(f"Unsupported LLM provider: {self.provider_name}")
        if self.provider_name == "martllm" and not re.fullmatch(r"[a-z0-9-]+/[a-z0-9._-]+", self.config.model, re.I):
            raise RuntimeError("MartLLM requires an explicit vendor/model ID")
        if self.provider_name == "humanizer":
            # A local llama-server. It speaks the OpenAI-compatible API, so the
            # same client and the same agent loop take it on; only the endpoint
            # and the model id change, and no API key comes into it.
            base_url = os.environ.get(HUMANIZER_URL_ENV_VAR, HUMANIZER_DEFAULT_URL).rstrip("/") + "/v1"
            model = os.environ.get(HUMANIZER_MODEL_ENV_VAR, HUMANIZER_DEFAULT_MODEL)
            self.config = replace(
                self.config,
                model=model,
                max_tokens=min(self.config.max_tokens, OPENAI_MAX_OUTPUT_TOKENS),
            )
            self.client = _openai_client("local-llama-server", timeout, base_url=base_url)
            return
        if self.provider_name == "openai":
            model = self.config.model
            if model.startswith("claude"):
                model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
            self.config = replace(
                self.config, model=model, max_tokens=min(self.config.max_tokens, OPENAI_MAX_OUTPUT_TOKENS)
            )
        api_key_name = {
            "openai": "OPENAI_API_KEY",
            "martllm": "MARTLLM_API_KEY",
            "anthropic": "ANTHROPIC_API_KEY",
        }[self.provider_name]
        api_key = self.config.api_key or os.environ.get(api_key_name)
        if not api_key:
            raise RuntimeError(
                f"{api_key_name} not set. Export it, pass --api-key, or add it to .env."
            )
        if self.provider_name in {"openai", "martllm"}:
            self.client = _openai_client(
                api_key, timeout,
                base_url=MARTLLM_BASE_URL if self.provider_name == "martllm" else None,
            )
        else:
            self.client = anthropic.Anthropic(api_key=api_key, timeout=anthropic.Timeout(float(timeout)))

    def _effective_max(self, max_tokens: int | None) -> int:
        """The completion budget that reaches the API.

        The configured value is the ceiling, never a floor: an explicit
        `max_tokens` argument may lower the budget but must never raise it past
        what the provider accepts.
        """
        requested = max_tokens or self.config.max_tokens
        return max(1, min(requested, self.config.max_tokens))

    def _thinking(self, max_tokens: int) -> dict[str, Any] | None:
        if self.config.thinking_budget <= 0:
            return None
        version = _model_version(self.config.model)
        if version is None or version >= _ADAPTIVE_MIN_VERSION:
            return {"type": "adaptive"}
        # Legacy extended thinking: the budget must stay below max_tokens
        # (and at the API minimum of 1024 tokens).
        budget = min(self.config.thinking_budget, max_tokens - _MIN_THINKING_BUDGET)
        return {"type": "enabled", "budget_tokens": max(budget, _MIN_THINKING_BUDGET)}

    def _system_block(self, system: str) -> list[dict[str, Any]]:
        # MF-1: the engine's routed mode identity goes in front of the worker's
        # own system prompt instead of replacing it, so the engine keeps its
        # metadata and the worker keeps the Titan personas.
        return [
            {
                "type": "text",
                "text": self.context.compose_system_prompt(system),
                "cache_control": {"type": "ephemeral"},
            }
        ]

    def call(self, system: str, messages: list[dict[str, Any]], max_tokens: int | None = None) -> str:
        effective_max = self._effective_max(max_tokens)
        if self.provider_name in {"openai", "humanizer", "martllm"}:
            response = self.client.chat.completions.create(
                model=self.config.model,
                max_tokens=effective_max,
                temperature=self.config.temperature,
                messages=[
                    {"role": "system", "content": self.context.compose_system_prompt(system)},
                    *messages,
                ],
            )
            return (response.choices[0].message.content or "").strip()

        kwargs: dict[str, Any] = {
            "model": self.config.model,
            "max_tokens": effective_max,
            "system": cast(Any, self._system_block(system)),
            "messages": cast(Any, messages),
        }
        thinking = self._thinking(effective_max)
        if thinking is not None:
            kwargs["thinking"] = cast(Any, thinking)
        response = self.client.messages.create(**kwargs)
        parts = [b.text for b in response.content if b.type == "text"]
        return "".join(parts).strip()

    def run_agent(
        self,
        system: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        tool_dispatch: Callable[[str, dict[str, Any]], tuple[str, bool]],
        max_iterations: int = 25,
        max_tokens: int | None = None,
        on_event: Callable[[str, dict[str, Any]], None] | None = None,
    ) -> AgentRunResult:
        if self.provider_name in {"openai", "humanizer", "martllm"}:
            return self._run_openai_agent(system, user_prompt, tools, tool_dispatch, max_iterations, max_tokens, on_event)

        system_blocks = self._system_block(system)
        messages: list[dict[str, Any]] = [{"role": "user", "content": user_prompt}]
        tool_calls: list[ToolCallRecord] = []
        final_text = ""
        stop_reason = ""
        thinking_content: list[str] = []
        iteration = 0
        effective_max = self._effective_max(max_tokens)

        for iteration in range(1, max_iterations + 1):
            kwargs: dict[str, Any] = {
                "model": self.config.model,
                "max_tokens": effective_max,
                "system": cast(Any, system_blocks),
                "messages": cast(Any, messages),
                "tools": cast(Any, tools),
            }
            thinking = self._thinking(effective_max)
            if thinking is not None:
                kwargs["thinking"] = cast(Any, thinking)
            response = self.client.messages.create(**kwargs)
            stop_reason = response.stop_reason or ""
            assistant_content: list[dict[str, Any]] = []
            tool_uses: list[Any] = []
            text_chunks: list[str] = []
            for block in response.content:
                if block.type == "text":
                    text_chunks.append(block.text)
                    assistant_content.append({"type": "text", "text": block.text})
                elif block.type == "tool_use":
                    tool_uses.append(block)
                    assistant_content.append(
                        {"type": "tool_use", "id": block.id, "name": block.name, "input": block.input}
                    )
                elif block.type == "thinking":
                    thinking_content.append(block.thinking)
                    assistant_content.append(
                        {"type": "thinking", "thinking": block.thinking, "signature": block.signature}
                    )
                elif block.type == "redacted_thinking":
                    # Must be round-tripped unchanged when thinking is on.
                    assistant_content.append({"type": "redacted_thinking", "data": block.data})
            if text_chunks:
                final_text = "\n".join(text_chunks).strip()
            if on_event:
                on_event(
                    "assistant_turn",
                    {
                        "iteration": iteration,
                        "text": final_text,
                        "tool_uses": len(tool_uses),
                        "thinking_tokens": getattr(response.usage, "thinking_tokens", 0),
                    },
                )

            if not tool_uses:
                break

            messages.append({"role": "assistant", "content": assistant_content})
            tool_results: list[dict[str, Any]] = []
            for tu in tool_uses:
                if on_event:
                    on_event("tool_use", {"name": tu.name, "input": tu.input})
                output, is_error = tool_dispatch(tu.name, dict(tu.input))
                tool_calls.append(
                    ToolCallRecord(name=tu.name, input=dict(tu.input), result=output, is_error=is_error)
                )
                if on_event:
                    on_event(
                        "tool_result",
                        {"name": tu.name, "is_error": is_error, "output_preview": output[:300]},
                    )
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": output,
                        "is_error": is_error,
                    }
                )
            messages.append({"role": "user", "content": tool_results})

        return AgentRunResult(
            final_text=final_text,
            tool_calls=tool_calls,
            stop_reason=stop_reason,
            iterations=iteration,
            thinking_content=thinking_content,
        )

    def _run_openai_agent(
        self,
        system: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        tool_dispatch: Callable[[str, dict[str, Any]], tuple[str, bool]],
        max_iterations: int,
        max_tokens: int | None,
        on_event: Callable[[str, dict[str, Any]], None] | None,
    ) -> AgentRunResult:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": self.context.compose_system_prompt(system)},
            {"role": "user", "content": user_prompt},
        ]
        tool_calls: list[ToolCallRecord] = []
        final_text = ""
        stop_reason = ""
        effective_max = self._effective_max(max_tokens)
        openai_tools = _openai_tools(tools)

        for iteration in range(1, max_iterations + 1):
            request: dict[str, Any] = {
                "model": self.config.model,
                "max_tokens": effective_max,
                "temperature": self.config.temperature,
                "messages": messages,
            }
            if openai_tools:
                request["tools"] = openai_tools
            response = self.client.chat.completions.create(**request)
            choice = response.choices[0]
            message = choice.message
            stop_reason = choice.finish_reason or ""
            final_text = (message.content or "").strip()
            response_tool_calls = list(message.tool_calls or [])

            if on_event:
                on_event(
                    "assistant_turn",
                    {"iteration": iteration, "text": final_text, "tool_uses": len(response_tool_calls)},
                )

            if not response_tool_calls:
                break

            messages.append(
                {
                    "role": "assistant",
                    "content": message.content,
                    "tool_calls": [
                        {
                            "id": tool_call.id,
                            "type": "function",
                            "function": {
                                "name": tool_call.function.name,
                                "arguments": tool_call.function.arguments,
                            },
                        }
                        for tool_call in response_tool_calls
                    ],
                }
            )
            for tool_call in response_tool_calls:
                arguments: dict[str, Any] = {}
                try:
                    arguments = json.loads(tool_call.function.arguments or "{}")
                    if not isinstance(arguments, dict):
                        raise ValueError("tool arguments must be an object")
                except (TypeError, ValueError, json.JSONDecodeError) as error:
                    output, is_error = f"Invalid tool arguments: {error}", True
                else:
                    if on_event:
                        on_event("tool_use", {"name": tool_call.function.name, "input": arguments})
                    output, is_error = tool_dispatch(tool_call.function.name, arguments)

                tool_calls.append(
                    ToolCallRecord(
                        name=tool_call.function.name,
                        input=arguments,
                        result=output,
                        is_error=is_error,
                    )
                )
                if on_event:
                    on_event(
                        "tool_result",
                        {"name": tool_call.function.name, "is_error": is_error, "output_preview": output[:300]},
                    )
                messages.append({
                    "role": "tool",
                    "tool_call_id": tool_call.id,
                    "content": output,
                })

        return AgentRunResult(
            final_text=final_text,
            tool_calls=tool_calls,
            stop_reason=stop_reason,
            iterations=iteration,
        )


def _openai_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": tool["name"],
                "description": tool.get("description", ""),
                "parameters": tool.get("input_schema", {"type": "object", "properties": {}}),
            },
        }
        for tool in tools
    ]

from __future__ import annotations

import os
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

DEFAULT_CONFIG_PATH = Path.cwd() / ".sisyphus" / "kronos.yaml"
KRONOS_HOME = Path.home() / ".sisyphus" / "kronos"
CONFIG_LOCK_TIMEOUT = 10.0


def _load_env() -> None:
    _ = load_dotenv(Path.cwd() / ".env", override=False)
    _ = load_dotenv(Path(__file__).resolve().parent.parent.parent / ".env", override=False)


@dataclass
class KronosConfig:
    default_model: str = "claude-sonnet-4-5"
    api_key: str | None = None
    thinking_budget: int = 32_000
    max_tokens: int = 64_000
    timeout: int = 600
    workdir: str = "."
    titan_overrides: dict[str, Any] | None = None

    def __post_init__(self) -> None:
        if self.titan_overrides is None:
            self.titan_overrides = {}


def load_config(path: Path | None = None) -> KronosConfig:
    _load_env()
    config_path = path or DEFAULT_CONFIG_PATH
    data: dict[str, Any] = {}
    if config_path.exists():
        with open(config_path) as f:
            loaded = yaml.safe_load(f) or {}
            if isinstance(loaded, dict):
                data = loaded

    api_key = (
        data.get("api_key")
        or os.environ.get("ANTHROPIC_API_KEY")
        or os.environ.get("KRONOS_API_KEY")
    )

    titan_overrides = data.get("titan_overrides", {})
    if not isinstance(titan_overrides, dict):
        titan_overrides = {}

    return KronosConfig(
        default_model=str(data.get("default_model", "claude-sonnet-4-5")),
        api_key=api_key,
        thinking_budget=int(data.get("thinking_budget", 32_000)),
        max_tokens=int(data.get("max_tokens", 64_000)),
        timeout=int(data.get("timeout", 600)),
        workdir=str(data.get("workdir", ".")),
        titan_overrides=titan_overrides,
    )


def save_config(config: KronosConfig, path: Path | None = None) -> None:
    config_path = path or DEFAULT_CONFIG_PATH
    config_path.parent.mkdir(parents=True, exist_ok=True)
    data: dict[str, Any] = {
        "default_model": config.default_model,
        "thinking_budget": config.thinking_budget,
        "max_tokens": config.max_tokens,
        "timeout": config.timeout,
        "workdir": config.workdir,
    }
    # The API key never reaches the disk. Load it from the environment.
    if config.titan_overrides:
        data["titan_overrides"] = config.titan_overrides
    lock_path = config_path.with_name(f"{config_path.name}.lock")
    deadline = time.monotonic() + CONFIG_LOCK_TIMEOUT
    while True:
        try:
            descriptor = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(descriptor)
            break
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Timed out waiting for configuration lock: {lock_path}")
            time.sleep(0.01)

    temporary_path: str | None = None
    try:
        descriptor, temporary_path = tempfile.mkstemp(
            prefix=f".{config_path.name}.",
            suffix=".tmp",
            dir=config_path.parent,
            text=True,
        )
        with os.fdopen(descriptor, "w") as handle:
            yaml.safe_dump(data, handle, default_flow_style=False)
        os.chmod(temporary_path, 0o600)
        os.replace(temporary_path, config_path)
        temporary_path = None
    finally:
        if temporary_path is not None:
            Path(temporary_path).unlink(missing_ok=True)
        lock_path.unlink(missing_ok=True)

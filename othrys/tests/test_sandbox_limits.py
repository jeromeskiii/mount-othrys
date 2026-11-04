from __future__ import annotations

import os
import sys
from pathlib import Path
import pytest

from othrys.sandbox import (
    CORRELATION_ID_ENV_VAR,
    MAX_CPU_SEC_ENV_VAR,
    MAX_FILE_BYTES_ENV_VAR,
    run_isolated,
    safe_env,
)


def test_safe_env_preserves_resource_and_correlation_vars():
    source = {
        "PATH": "/bin:/usr/bin",
        "UNSAFE_SECRET": "secret_token_123",
        MAX_CPU_SEC_ENV_VAR: "30",
        MAX_FILE_BYTES_ENV_VAR: "1000000",
        CORRELATION_ID_ENV_VAR: "corr-1234",
    }
    cleaned = safe_env(source)
    assert cleaned["PATH"] == "/bin:/usr/bin"
    assert cleaned[MAX_CPU_SEC_ENV_VAR] == "30"
    assert cleaned[MAX_FILE_BYTES_ENV_VAR] == "1000000"
    assert cleaned[CORRELATION_ID_ENV_VAR] == "corr-1234"
    assert "UNSAFE_SECRET" not in cleaned


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS Seatbelt isolation only")
def test_run_isolated_enforces_max_file_size_limit(tmp_path: Path):
    target_file = tmp_path / "capped.txt"
    # Execute python script to write 4096 bytes, but limit to 1024 bytes
    script = (
        f"with open({repr(str(target_file))}, 'w') as f:\n"
        f"    f.write('X' * 4096)\n"
    )
    result = run_isolated(
        [sys.executable, "-c", script],
        workdir=tmp_path,
        timeout=10,
        write_paths=[tmp_path],
        max_file_size_bytes=1024,
    )
    # The OS kernel raises EFBIG / [Errno 27] File too large
    assert result.returncode != 0
    assert "File too large" in result.stderr
    assert target_file.exists()
    assert target_file.stat().st_size <= 1024

from __future__ import annotations

import os
import sys
from pathlib import Path
import pytest

from othrys.sandbox import (
    CORRELATION_ID_ENV_VAR,
    MAX_ADDRESS_SPACE_BYTES_ENV_VAR,
    MAX_CPU_SEC_ENV_VAR,
    MAX_FILE_BYTES_ENV_VAR,
    MAX_PROCESSES_ENV_VAR,
    apply_resource_limits,
    resolve_resource_limits,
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


def test_safe_env_keeps_the_new_ceiling_variables():
    source = {
        MAX_ADDRESS_SPACE_BYTES_ENV_VAR: "1048576",
        MAX_PROCESSES_ENV_VAR: "8",
    }
    cleaned = safe_env(source)

    assert cleaned[MAX_ADDRESS_SPACE_BYTES_ENV_VAR] == "1048576"
    assert cleaned[MAX_PROCESSES_ENV_VAR] == "8"


def test_no_ceiling_is_requested_unless_one_is_set():
    limits = resolve_resource_limits({})

    assert limits.cpu_seconds is None
    assert limits.file_size_bytes is None
    assert limits.address_space_bytes is None
    assert limits.processes is None


def test_the_environment_supplies_the_ceilings():
    limits = resolve_resource_limits(
        {
            MAX_CPU_SEC_ENV_VAR: "30",
            MAX_FILE_BYTES_ENV_VAR: "1000000",
            MAX_ADDRESS_SPACE_BYTES_ENV_VAR: "2097152",
            MAX_PROCESSES_ENV_VAR: "16",
        }
    )

    assert limits.cpu_seconds == 30
    assert limits.file_size_bytes == 1_000_000
    assert limits.address_space_bytes == 2_097_152
    assert limits.processes == 16


def test_an_explicit_argument_beats_the_environment():
    limits = resolve_resource_limits(
        {MAX_CPU_SEC_ENV_VAR: "30", MAX_FILE_BYTES_ENV_VAR: "1000000"},
        max_cpu_seconds=5,
        max_file_size_bytes=512,
    )

    assert limits.cpu_seconds == 5
    assert limits.file_size_bytes == 512


def test_a_limit_the_kernel_refuses_does_not_fail_the_run():
    """macOS refuses to lower RLIMIT_AS. The worker still has to start."""
    apply_resource_limits(resolve_resource_limits({MAX_ADDRESS_SPACE_BYTES_ENV_VAR: "1048576"}))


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


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS Seatbelt isolation only")
def test_run_isolated_enforces_the_process_ceiling(tmp_path: Path):
    """A worker may not fork past its process ceiling."""
    script = (
        "import os\n"
        "try:\n"
        "    os.fork()\n"
        "    print('FORKED')\n"
        "except OSError as error:\n"
        "    print('FORK FAILED:', error.errno)\n"
    )
    env = {**os.environ, MAX_PROCESSES_ENV_VAR: "1"}

    limited = run_isolated(
        [sys.executable, "-c", script],
        workdir=tmp_path,
        timeout=15,
        env=env,
        write_paths=[tmp_path],
    )
    control_env = {key: value for key, value in os.environ.items() if key != MAX_PROCESSES_ENV_VAR}
    control = run_isolated(
        [sys.executable, "-c", script],
        workdir=tmp_path,
        timeout=15,
        env=control_env,
        write_paths=[tmp_path],
    )

    assert "FORK FAILED" in limited.stdout
    assert "FORKED" in control.stdout

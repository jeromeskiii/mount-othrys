# Validation Report: Ultron-Vibra Remediation & Hardening (2026-11-04)

## Context

Following a comparative review against Ultron-Vibra (`/Volumes/Vault 1/3uilds/ultron-vibra`), Mount Othrys implemented three hardening capabilities:
1. **Adversarial Boundary Trials**: Active probes verifying that isolation, command guards, audit logs, and resource limits hold under adversarial inputs.
2. **Kernel Resource Limits**: Kernel-enforced file size (`RLIMIT_FSIZE`) and CPU limits (`RLIMIT_CPU`) on subprocess workers.
3. **Correlation Tracking**: Unified `correlationId` linking run records, audit events, and child worker environments.

## Implementation Details

### 1. Adversarial Boundary Trials (`trials/`)
- `trials/runner.mjs`: Central probe runner reporting PASS/FAIL/SKIP across probes.
- `trials/probes/sandbox-boundary.mjs`: Tests Seatbelt filesystem isolation (write allowed in root, write denied outside root, read denied to `~/.ssh`).
- `trials/probes/tool-guard-rejection.mjs`: Tests that `guardCommand` rejects destructive patterns, path traversal, command injection, and unapproved binaries.
- `trials/probes/audit-integrity-tamper.mjs`: Tests that `AuditTrail.verify()` detects modified payloads, deleted records, and corrupted lines.
- `trials/probes/resource-limit-ceiling.mjs`: Tests that writing beyond `RLIMIT_FSIZE` triggers kernel `File too large` and caps disk usage.
- Integration: Added `npm run trials`, `make trials`, `scripts/run-trials.sh`, and Step `[12/12]` in `check-all.sh`.

### 2. Kernel Resource Limits (`othrys/src/othrys/sandbox.py`)
- Added `max_file_size_bytes` and `max_cpu_seconds` to `run_isolated`.
- Reads `OTHRYS_MAX_FILE_BYTES` and `OTHRYS_MAX_CPU_SEC` with fail-closed handling.
- Applied in child process via `preexec_fn` with Python's standard `resource` module.
- Preserved across environment sanitization in `safe_env`.
- Regression test: `othrys/tests/test_sandbox_limits.py`.

### 3. Correlation Tracking
- Added `correlationId` to `RunRecord` in `engine/src/storage/RunJournal.ts`.
- Added `correlationId` to `AuditEntry` and `hashAuditEntry` in `engine/src/storage/AuditTrail.ts`.
- Added `correlationId` to `WorkflowRunnerOptions` and `TitanInput` in `engine/src/workflow/runner.ts` and `engine/src/adapters/types.ts`.
- Passed down to Python workers via `OTHRYS_CORRELATION_ID` in `engine/src/adapters/python-bridge.ts`.
- Added `correlation_id` to `EngineContext` in `othrys/src/othrys/context.py`.

## Validation Evidence

- **Boundary Trials (`node trials/runner.mjs`)**: 4/4 probes passed, 15 total checks passed.
- **Python Unit Tests**: 143 tests passed (including `test_sandbox_limits.py` and `test_context.py`).
- **TypeScript Unit Tests**: 141 tests passed across 18 test files (including `auditTrail.test.ts` and `runJournal.test.ts`).
- **All Monorepo Gates (`bash check-all.sh`)**: 12/12 checks passed.
- **Makefile All Targets (`make check`)**: passed.
- **Stop-Slop Linter**: 0 violations across all 8 target files.

## Remaining Risks

1. **Platform Sandboxing**: macOS Seatbelt (`sandbox-exec`) is enforced on Darwin; Linux containment awaits equivalent namespaces or seccomp isolation.
2. **Historical Reports**: Prior audit files in `docs/` retain legacy text for historical continuity.

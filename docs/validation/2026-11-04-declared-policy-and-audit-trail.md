# Declared Boundary Parity, Audit Trail, and Security Posture Gate

## Scope and Context

Following a comparative review against Jarvis-05 (`/Volumes/Vault 1/3uilds/Jarvis-05`),
mount-othrys identified three architectural improvements:
1. Turning documented boundary claims into an executable declared policy file (`.suit/policy.yaml`).
2. Providing a tamper-evident, hash-chained audit trail (`AuditTrail.ts`) and verification command (`audit-verify`).
3. Adding a continuous security posture check (`scripts/check-security-posture.sh`) powered by Jarvis-05.

## Findings and Remediations

- **Declared Policy Parity**:
  `.suit/policy.yaml` declares the full repository security boundary (allowed executables, read-only git subcommands, npm/make scripts, python modules, blocked paths, blocked command patterns, and per-Titan writable paths and python tools).
  `scripts/check-policy-declaration.sh` and `engine/scripts/policy-declaration.mjs` verify that `.suit/policy.yaml` exactly matches the engine's enforced boundaries in `tool-guard.ts` and `registry.ts`.
  Regression test: `engine/tests/policyDeclaration.test.ts` asserts that widened declarations are rejected with exit code 1.

- **Tamper-Evident Audit Trail**:
  `engine/src/storage/AuditTrail.ts` implements append-only, SHA-256 hash-chained logging to `<workdir>/.sisyphus/audit.jsonl`.
  `AuditTrail.verify()` identifies tampered records, broken links, invalid JSON, and missing hashes.
  `engine/src/cli.ts` exposes `mount-othrys audit-verify` to verify the trail from the CLI.
  `WorkflowRunner` automatically appends `run.started`, `run.completed`, and `run.failed` entries with subject, operator, timestamp, and hash chaining.
  Tests: `engine/tests/auditTrail.test.ts` (10 tests) and `engine/tests/auditVerifyCli.test.ts` (2 tests).

- **Security Posture Gate**:
  `scripts/check-security-posture.sh` runs Jarvis-05's `posture` and `secrets` checks across the repository.
  Fails if posture is not `SUPPORTED` or if any `HIGH` severity secret exposures are found.
  Reports `NOT RUN` cleanly if Jarvis-05 is not present or uninstalled.
  CI: Added `declared-policy`, `audit-trail`, and `security-posture` jobs to `.github/workflows/ci.yml`.

## Evidence and Verification

- `./check-all.sh`: 10/10 steps PASS
- `make check`: PASS
- `python3 -m pytest -q`: 141 passed in Python Titans
- `engine/tests/`: all test files PASS (including `auditTrail.test.ts`, `auditVerifyCli.test.ts`, `policyDeclaration.test.ts`)
- `scripts/check-policy-declaration.sh`: PASS (declared policy matches enforced boundary)
- `scripts/check-security-posture.sh`: PASS (no HIGH secret findings)

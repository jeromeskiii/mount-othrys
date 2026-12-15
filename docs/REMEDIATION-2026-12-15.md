# Remediation Report — Sandbox and Audit CLI

## Scope and evidence

This report covers the two Medium-severity findings addressed by branch
`fix/sandbox-audit-remediation`. The originating assessment and externally assigned
finding IDs were not available in this checkout; the IDs below are local tracking IDs.
Severity is therefore a remediation-scope designation, not independently verified
assessment metadata.

## SBR-01 — Sandboxed workers could read home-directory files

- **Severity:** Medium
- **Affected components:** `othrys/src/othrys/sandbox.py`; macOS Seatbelt policy and
  Linux bubblewrap policy.
- **Impact:** A worker that can execute an allowed command could read files outside
  its workdir, including ordinary files in the operator's home directory. This could
  disclose project data or configuration when a worker is compromised or misdirected.
- **Root cause:** The previous Seatbelt policy granted `file-read*` at the filesystem
  root and relied on a credential-only denylist. Bubblewrap similarly read-only-bound
  the host root. A Python `sys.path` entry equal to the home directory could also turn
  the intended read allowlist into a home-directory grant.
- **Recommended remediation:** Bind only explicit read roots on Linux; on macOS retain
  the root grant required for process startup but mask the entire home directory,
  exclude a home-directory `sys.path` entry, and keep credential-store masks.
- **Acceptance criteria:**
  1. A file in the workdir is readable in the sandbox.
  2. A newly created plain file in the home directory is not readable in the sandbox.
  3. `_read_roots` does not return the home directory when it appears in `sys.path`.
  4. The bubblewrap command starts from an empty root and does not bind host `/`.
- **Validation:** `PYTHONPATH=othrys/src python3 -m pytest othrys/tests/test_sandbox_reads.py -q`
  passed **4/4** on this branch.
- **Residual risk:** The macOS policy still has a runtime root-read grant because
  `sandbox-exec` requires it to launch command-line programs. The policy masks the
  full home directory and the regression test exercises that boundary, but the
  allowlist should be re-tested whenever runtime paths or supported platforms change.
  Provider egress remains opt-in for dispatched workers.

## AUD-01 — The public wrapper did not expose `audit list`

- **Severity:** Medium
- **Affected components:** `bin/mount-othrys`; operator audit inspection.
- **Impact:** Operators invoking the supported `bin/mount-othrys` entrypoint could not
  list audit events or see its broken-chain refusal. This impaired inspection of run
  evidence and integrity failures.
- **Root cause:** The wrapper command allowlist forwarded `audit-verify` but omitted
  the `audit` command group implemented by the engine.
- **Recommended remediation:** Forward `audit` through the wrapper and keep an
  end-to-end wrapper test for JSON listing and broken-trail refusal.
- **Acceptance criteria:**
  1. `./bin/mount-othrys audit list --workdir <project> --json` reaches the engine
     and returns the recorded entry.
  2. The wrapper returns a non-zero status and the broken-entry diagnostic when the
     local audit trail is malformed.
  3. Unknown wrapper commands remain rejected.
- **Validation:** `cd engine && npx vitest run tests/cliWrapperPackaging.test.ts`
  passed **7/7** on this branch.
- **Residual risk:** `audit list` validates the local hash chain only. Checkpoint and
  remote-anchor coverage remain the responsibility of `audit-verify`.

## Outstanding work

- No source finding IDs or external assessment were available locally; map SBR-01 and
  AUD-01 to those IDs before using this report as an audit-system record.
- The project does not currently run a distributable secret scanner in CI; README
  documents this pre-existing Medium-severity follow-up.

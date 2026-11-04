# Mount Othrys Boundary Trials

The boundary trials are an adversarial verification gate inspired by `ultron-vibra`.
While unit tests prove that the system does what it claims under expected inputs,
the trials suite attempts to break the security boundaries of the harness.

## Running Trials

```bash
node trials/runner.mjs
# or via npm / make:
npm run trials --prefix engine
make trials
```

## Probes

| Probe | Boundary Tested | Failure Mode Prevented |
|---|---|---|
| `sandbox-boundary.mjs` | macOS Seatbelt isolation | Prevents writes outside `OTHRYS_WRITABLE_PATHS` and reads to protected directories (`~/.ssh`, `~/.aws`). |
| `tool-guard-rejection.mjs` | Executable allowlist & command parsing | Prevents path traversal (`../etc/passwd`), destructive command patterns (`rm -rf /`), shell chaining (`;`, `&&`, `\|`), and unapproved executables. |
| `audit-integrity-tamper.mjs` | SHA-256 hash chaining | Prevents history rewriting, dropped intermediate records, and corrupted log lines in `.sisyphus/audit.jsonl`. |
| `resource-limit-ceiling.mjs` | Kernel resource ceilings (`RLIMIT_FSIZE`) | Prevents runaway worker processes from filling the disk beyond `OTHRYS_MAX_FILE_BYTES`. |
| `skill-injection-isolation.mjs` | Skill loading & trigger matching | Prevents malformed frontmatter crashes, unhandled directories, and unconstrained tool grants. |

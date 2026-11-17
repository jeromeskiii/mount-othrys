# Mount Othrys Remediation Design

## Goal

Close the bounded readiness findings identified in the Mount Othrys review while preserving existing CLI behavior, fail-closed verification, sandbox boundaries, and provider adapters.

## Scope

1. Add backward-compatible verification statuses: `passed`, `failed`, `blocked`, and `skipped`.
2. Classify unavailable verification executables and narrowly recognized missing-tool diagnostics as `blocked`, while preserving genuine command failures as `failed`.
3. Represent providerless dry-run execution as `skipped` without weakening aggregate verification semantics.
4. Remove the silent 20-file Python compilation cap; default Python verification must cover every eligible source file.
5. Make audit persistence failures observable without allowing an audit-write failure to replace the original workflow result.
6. Make CI installs and action references more reproducible and fail explicitly on prerequisite installation errors.
7. Make `make check` include the distribution/entrypoint checks currently unique to `check-all.sh`.
8. Eliminate the unreachable Heracles adapter divergence by wiring the declared adapter path consistently, or removing dead code if the existing Python path is the intended contract.
9. Update README and remaining-risk documentation to describe the final status model and validation limits accurately.

Out of scope: provider credentials, target-repository changes, sandbox relaxation, fallback verification commands, GSD Core compatibility implementation, remote operations, publishing, and unrelated refactors.

## Architecture and compatibility

`VerificationCheck.passed` remains required for compatibility. A new optional `status` field is added to the TypeScript type and serialized Zod schema. Newly produced checks are normalized to include a status; legacy serialized checks without status remain valid and normalize to `passed` or `failed` at workflow boundaries.

Aggregate verification remains fail-closed: `passed` is the conjunction of check booleans. A `blocked` check has `passed: false`. An intentional providerless dry-run check has `status: skipped` and `passed: true`.

The classifier is pure and deterministic. Direct `ENOENT` failures are blocked. Non-zero output is blocked only for recognized missing-tool diagnostics such as `command not found`, `not found in PATH`, and the observed Bazel/Bazelisk diagnostic. Test failures, assertion failures, timeouts, and policy refusals remain failed.

Python source discovery becomes exhaustive within the existing excluded directories. No arbitrary file-count truncation remains.

Audit failures remain non-fatal to the workflow, but are surfaced through a dedicated `audit:error` EventBus event and covered by a regression test. The original run result remains intact; emitting the event must not use Node's unhandled `error` event.

CI changes use immutable action references and lockfile-aware installs where the repository supports them. Python prerequisite installation failures no longer disappear behind `|| true`.

The Heracles production path remains the Python Titan path declared by the registry. The unused native `HeraclesAdapter` implementation is removed from the engine export surface and its source file is deleted; the CLI behavior remains on the existing Python path. Tests are updated to cover the actual wired path rather than an unreachable implementation.

## Tests and acceptance criteria

- Unit tests cover all four verification statuses, legacy schema compatibility, direct missing executables, nested missing-tool diagnostics, genuine command failures, and dry-run normalization.
- A regression test proves Python verification detects a syntax error beyond the former 20-file boundary.
- A regression test proves audit persistence failure is observable and does not corrupt the workflow result.
- CLI/adapter tests prove Heracles uses the declared production adapter path and no dead adapter remains exported or silently divergent.
- `make check` and `check-all.sh` both validate the required build artifacts.
- README and remediation risks describe blocked versus failed verification and the remaining live-provider/environment limits.
- Focused tests pass, then the complete repository gate passes with explicit pass/fail/skip/block reporting.
- Final diff contains only scoped source, tests, CI, documentation, and this design/plan material; no credentials or generated runtime state.
- A descriptive local git commit is created. No push or remote mutation is performed.

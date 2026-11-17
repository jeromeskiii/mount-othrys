# Verifier Blocked-Status Remediation Design

## Context

Mount Othrys target verification currently represents every non-zero verification
command as `passed: false`. When a target cannot start because a required tool is
absent, this looks identical to a real build, test, or lint failure. The Beads
verification run demonstrated the distinction: `make check` could not start its
Bazel-backed gate because neither `bazel` nor `bazelisk` was available.

The remediation is Mount Othrys-only. It must not install target dependencies,
bypass sandboxing, or replace a target's canonical checks with weaker commands.

## Goals

- Expose a backward-compatible per-check status of `passed`, `failed`, `blocked`,
  or `skipped`.
- Classify missing verification executables and known nested tool-discovery
  failures as `blocked` with actionable diagnostics.
- Preserve the existing `passed: boolean` contract and fail-closed aggregate
  behavior.
- Keep genuine non-zero build, test, lint, and policy failures classified as
  `failed`.
- Represent providerless dry-run execution as `skipped` while keeping its current
  successful aggregate behavior when target verification passes.
- Add deterministic tests for all four statuses and document the semantics and
  remaining environment risks in the README.

## Non-goals

- Installing Bazel, Bazelisk, Go, or any other target dependency.
- Changing Beads or any other target repository.
- Falling back from a canonical target command to a weaker substitute.
- Changing sandbox boundaries, `--verify-host` authorization, command allowlists,
  timeouts, or retry behavior.
- Introducing a new provider or requiring live model execution.

## Design

### Result contract

Add a `VerificationStatus` union with the four statuses and add a `status` field
to `VerificationCheck`. The existing `passed` field remains present and retains
its current meaning for compatibility:

- `passed` → `passed: true`
- `failed` → `passed: false`
- `blocked` → `passed: false`
- `skipped` → `passed: true` when the skip is an intentional providerless
  dry-run step

The validation schema accepts the new field while continuing to accept existing
serialized checks that do not contain it. Newly produced checks are normalized
so CLI JSON and run journals expose the status.

The aggregate `VerificationResult.passed` remains the conjunction of each check's
`passed` value. A blocked target check therefore still fails the workflow, but
callers can distinguish an unavailable environment from a failed target test.

### Classification

The verifier keeps its current command discovery and execution order.

1. Refused commands remain `failed`; command-policy refusal is a security failure,
   not an environment block.
2. Successful commands become `passed`.
3. A direct process-start failure caused by a missing executable becomes `blocked`
   and names the executable and target workdir.
4. A non-zero command result is classified as `blocked` only for a narrowly scoped
   missing-tool diagnostic, including `command not found`, `not found in PATH`,
   and the observed Bazel/Bazelisk message. Other non-zero results remain `failed`.
5. The existing no-checks fail-closed result remains `failed`.
6. The providerless dry-run adapter check becomes `skipped`; target checks still
   determine whether the overall verification passes.

The original stderr/stdout detail is retained and prefixed with a concise
classification/remediation message. The verifier does not attempt to install or
repair the missing tool.

## Testing

- Unit-test the status normalization and schema compatibility.
- Unit-test direct missing-executable classification deterministically.
- Unit-test the observed Bazel/Bazelisk nested diagnostic and a normal non-zero
  test failure to prevent over-classification.
- Update the existing dry-run test to assert `skipped`.
- Run the complete Mount Othrys gate (`./check-all.sh` or the repository's
  documented equivalent).
- Re-run Mount Othrys dry-run verification against Beads. It should report a
  blocked `make-check` with an actionable Bazel/Bazelisk message unless the local
  environment has been configured since the baseline run.

## Documentation and risks

Update the README's CLI and quality-assurance sections to show the status model,
explain that blocked is distinct from failed, and state that target tooling is
never installed or substituted automatically. Add the Beads observation to the
remaining-risks section: a blocked result is honest evidence that the canonical
target gate did not execute, not a passing or equivalent fallback.

## Acceptance criteria

- Existing successful target verification behavior and `passed` consumers remain
  compatible.
- The Beads failure is reported as `blocked`, names Bazel/Bazelisk, and exits
  unsuccessful at the aggregate workflow level.
- Genuine target failures remain `failed`.
- Providerless dry-runs expose `skipped` for the skipped Titan execution.
- Focused and complete tests pass, with skips and external blocks reported
  explicitly.
- README and remaining risks describe the behavior accurately.
- The final commit contains only the scoped implementation, tests, documentation,
  and this approved design record; no secrets or target-repository artifacts.

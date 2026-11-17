# Verifier Blocked-Status Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Distinguish unavailable target verification tooling from genuine target failures while preserving Mount Othrys's existing aggregate verification contract and fail-closed behavior.

**Architecture:** Keep `VerificationCheck.passed` as the compatibility field and add an optional per-check `status` union. The verifier classifies direct spawn failures and narrowly recognized missing-tool diagnostics as `blocked`; the workflow runner normalizes legacy adapter checks and marks providerless dry-run execution as `skipped`. No target dependency installation, fallback command, sandbox change, or Beads modification is introduced.

**Tech Stack:** TypeScript, Node.js, Zod, Vitest, Mount Othrys workflow verifier, README documentation.

---

## Task 1: Add the status contract and deterministic failing tests

**Files:**
- Modify: `engine/src/modes/types.ts:124-133`
- Modify: `engine/src/validation/schemas.ts:42-51`
- Create: `engine/tests/verifier.test.ts`

- [ ] **Step 1: Add the status type without removing `passed`**

In `engine/src/modes/types.ts`, define the union immediately before `VerificationCheck` and add an optional `status` field:

```ts
export type VerificationStatus = 'passed' | 'failed' | 'blocked' | 'skipped'

export interface VerificationCheck {
  name: string
  passed: boolean
  status?: VerificationStatus
  detail: string
}
```

Export `VerificationStatus` from `engine/src/modes/index.ts` and `engine/src/index.ts` alongside the existing verification types.

- [ ] **Step 2: Make the serialized schema accept legacy and new checks**

In `engine/src/validation/schemas.ts`, add a status enum and optional field while retaining the existing required fields:

```ts
export const VerificationStatusSchema = z.enum(['passed', 'failed', 'blocked', 'skipped'])

export const VerificationCheckSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  status: VerificationStatusSchema.optional(),
  detail: z.string(),
})
```

Export `VerificationStatusSchema` only if existing validation exports expose schemas; otherwise keep it local to `schemas.ts` and cover it through `validateVerificationResult` tests.

- [ ] **Step 3: Write failing status-classification tests**

Create `engine/tests/verifier.test.ts` with deterministic tests for the pure classifier that will be exported by the verifier:

```ts
import { describe, expect, it } from 'vitest'
import { classifyVerificationFailure } from '../src/workflow/verifier.js'

describe('verification failure classification', () => {
  it('blocks a missing direct executable', () => {
    expect(classifyVerificationFailure(['bazel', 'test', '//...'], { code: 'ENOENT' })).toBe('blocked')
  })

  it('blocks the observed nested Bazel/Bazelisk diagnostic', () => {
    expect(classifyVerificationFailure(
      ['make', 'check'],
      {
        code: 1,
        stderr: 'bazel not found in PATH (tried bazel, bazelisk)',
      },
    )).toBe('blocked')
  })

  it('does not turn a genuine target failure into a block', () => {
    expect(classifyVerificationFailure(
      ['npm', 'test'],
      { code: 1, stderr: 'Test Suites: 1 failed, 3 passed' },
    )).toBe('failed')
  })
})
```

Add a schema compatibility test to the same file or the existing validation test location. It must prove that `{ name, passed, detail }` still validates and that a check with `status: 'blocked'` validates.

- [ ] **Step 4: Run only the new tests and confirm they fail for the intended reason**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/verifier.test.ts
```

Expected: FAIL because `classifyVerificationFailure` and the new status contract are not implemented yet. Do not proceed if the failure is an unrelated TypeScript or test-discovery error.

## Task 2: Implement status normalization and missing-tool classification

**Files:**
- Modify: `engine/src/workflow/verifier.ts:1-91`
- Modify: `engine/src/workflow/runner.ts:133-191`
- Modify: `engine/src/validation/schemas.ts` only if Task 1 exposes a schema mismatch

- [ ] **Step 1: Add a single status-to-boolean constructor**

In `engine/src/workflow/verifier.ts`, add:

```ts
import type { VerificationCheck, VerificationResult, VerificationStatus } from '../modes/types.js'

function makeCheck(name: string, status: VerificationStatus, detail: string): VerificationCheck {
  return {
    name,
    status,
    passed: status === 'passed' || status === 'skipped',
    detail,
  }
}
```

Use this constructor for every check produced by `runVerifications`, including command-policy refusal, command success, command failure, no-checks fail-closed, and file checks.

- [ ] **Step 2: Implement the narrow failure classifier**

Export this pure function from `engine/src/workflow/verifier.ts`:

```ts
export function classifyVerificationFailure(
  argv: string[],
  error: { code?: string | number; stderr?: string; stdout?: string },
): VerificationStatus {
  if (error.code === 'ENOENT') return 'blocked'

  const detail = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
  if (
    /\bcommand not found\b/i.test(detail) ||
    /\bnot found in PATH\b/i.test(detail) ||
    /\b(?:bazel|bazelisk) not found\b/i.test(detail) ||
    /\btried bazel, bazelisk\b/i.test(detail)
  ) {
    return 'blocked'
  }

  return 'failed'
}
```

Keep `argv` in the signature so direct-spawn diagnostics can name the executable even when the error has no useful stderr. Do not classify module-resolution errors, assertion failures, timeouts, or nonzero test exits as blocked.

- [ ] **Step 3: Preserve diagnostics while making blocks actionable**

In the command catch path, derive the status from `classifyVerificationFailure`. For blocked checks, prefix the retained command output with an explicit remediation message:

```ts
const status = classifyVerificationFailure(command.argv, error)
const rawDetail = (error.stderr || error.stdout || `exit code ${error.code ?? 1}`).trim().slice(0, 500)
const detail = status === 'blocked'
  ? `Blocked: required verification tooling is unavailable. Install/configure the missing executable and rerun the canonical target check. ${rawDetail}`
  : rawDetail
checks.push(makeCheck(command.name, status, detail))
```

For `ENOENT`, include `command.argv[0]` in the detail so a direct missing executable is actionable even with empty stderr.

- [ ] **Step 4: Normalize legacy adapter checks and mark dry-run as skipped**

In `engine/src/workflow/runner.ts`, add a local normalization helper near the runner implementation:

```ts
function normalizeVerificationChecks(checks: VerificationCheck[]): VerificationCheck[] {
  return checks.map(check => ({
    ...check,
    status: check.status ?? (check.passed ? 'passed' : 'failed'),
  }))
}
```

Import `VerificationCheck` as a type. Set the providerless dry-run check to:

```ts
checks: [{
  name: 'dry-run',
  passed: true,
  status: 'skipped',
  detail: 'Titan execution skipped by explicit request',
}]
```

Normalize adapter checks before constructing the aggregate result, while retaining the existing `passed` values and aggregate conjunction. Do not change workflow status from `failed` when a target check is blocked.

- [ ] **Step 5: Run focused tests and confirm they pass**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/verifier.test.ts tests/engine.test.ts
```

Expected: all focused tests pass, including the existing target-verification behavior and the new blocked/skipped assertions.

## Task 3: Add regression coverage for end-to-end JSON and dry-run behavior

**Files:**
- Modify: `engine/tests/engine.test.ts:105-127, 145-164, 221-233`
- Modify: `engine/tests/verifier.test.ts`

- [ ] **Step 1: Assert dry-run status without weakening its aggregate result**

Update the existing providerless dry-run test to assert both:

```ts
expect(result.verification).toMatchObject({ passed: true })
expect(result.verification.checks).toEqual([
  expect.objectContaining({ name: 'dry-run', status: 'skipped', passed: true }),
])
```

- [ ] **Step 2: Assert real target failures remain failed**

Extend the existing failing-target test with:

```ts
expect(result.verification.checks).toEqual([
  expect.objectContaining({ name: 'test', status: 'failed', passed: false }),
])
```

Keep the existing `result.status === 'failed'` assertion.

- [ ] **Step 3: Assert a blocked target remains unsuccessful at workflow level**

Add an engine-level test that supplies a deterministic custom verifier command whose executable does not exist and runs with `verifyHost: true`. Assert:

```ts
expect(result.verification.passed).toBe(false)
expect(result.status).toBe('failed')
expect(result.verification.checks).toEqual([
  expect.objectContaining({ status: 'blocked', passed: false }),
])
expect(result.verification.checks[0]?.detail).toContain('unavailable')
```

Use a unique non-existent executable name and remove any temporary run directory in the test cleanup.

- [ ] **Step 4: Run the focused regression suite**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/verifier.test.ts tests/engine.test.ts
```

Expected: all verifier and engine tests pass with no snapshot changes.

## Task 4: Update README and remaining risks

**Files:**
- Modify: `README.md:196-226, 255-321`

- [ ] **Step 1: Document the status model in CLI usage**

After the dry-run examples, add a short example explaining that JSON verification checks expose `status` values:

```md
Verification checks expose `status` as `passed`, `failed`, `blocked`, or
`skipped`. `blocked` means the canonical target check could not start because
required tooling was unavailable; it is not a passing fallback.
```

- [ ] **Step 2: Update the quality-assurance semantics**

In the QA section, state that target verification remains fail-closed: a blocked
check keeps the aggregate workflow unsuccessful, while the status distinguishes
a missing environment dependency from a target test failure. State explicitly
that Mount Othrys never installs target tools or substitutes weaker commands.

- [ ] **Step 3: Add the observed Beads risk**

Add a remaining-risk bullet:

```md
- Target verification can be **blocked** when a canonical external tool is absent
  (for example, Beads' Bazel-backed `make check` without `bazel` or `bazelisk`).
  Mount Othrys reports the block and remediation hint but does not install the
  dependency or downgrade to a weaker target command; the canonical check must be
  rerun after the target environment is configured.
```

- [ ] **Step 4: Run documentation-sensitive tests**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/routingTable.test.ts tests/buildContract.test.ts
```

Expected: README routing and build-contract checks pass with the new explanatory
text.

## Task 5: Run full validation and the real Beads remediation check

**Files:**
- No new files; inspect the complete diff and generated artifacts.

- [ ] **Step 1: Run the complete Mount Othrys gate**

Run from the Mount Othrys root:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys"
./check-all.sh
```

Expected: exit 0 with all available TypeScript, Python, package, policy, parity,
and boundary checks passing. Record every skipped or externally blocked check;
do not convert an environment block into a pass.

- [ ] **Step 2: Re-run the Beads target verification through Mount Othrys**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys"
./bin/mount-othrys ask --dry-run --verify --verify-host --json \
  --workdir "/Users/ohmskiii/beads" \
  "Run the target repository verification checks and report the results"
```

Expected with the current environment: exit nonzero, `make-check` has
`status: "blocked"`, the detail names Bazel/Bazelisk, and the aggregate
`verification.passed` remains false. If Bazelisk is installed before execution,
run the canonical Beads gate instead and report its actual pass/fail/skip result.

- [ ] **Step 3: Review the final diff and repository boundaries**

Run:

```bash
git -C "/Volumes/Vault 1/3uilds/mount-othrys" status --short
git -C "/Volumes/Vault 1/3uilds/mount-othrys" diff --check
git -C "/Volumes/Vault 1/3uilds/mount-othrys" diff --stat
```

Confirm that only the verifier source, types/schema, focused tests, README, and
approved plan/spec files are included. Confirm no `.env`, API key, Beads
`.sisyphus/` artifacts, build output, or unrelated files are staged.

- [ ] **Step 4: Commit the implementation locally**

After the checks above pass or are explicitly recorded as blocked, stage only the
Mount Othrys files and commit:

```bash
git -C "/Volumes/Vault 1/3uilds/mount-othrys" add \
  engine/src/modes/types.ts \
  engine/src/modes/index.ts \
  engine/src/index.ts \
  engine/src/validation/schemas.ts \
  engine/src/workflow/verifier.ts \
  engine/src/workflow/runner.ts \
  engine/tests/verifier.test.ts \
  engine/tests/engine.test.ts \
  README.md \
  docs/superpowers/specs/2026-11-17-verifier-blocked-status-design.md \
  docs/superpowers/plans/2026-11-17-verifier-blocked-status-remediation.md

git -C "/Volumes/Vault 1/3uilds/mount-othrys" diff --cached --check
git -C "/Volumes/Vault 1/3uilds/mount-othrys" commit -m "fix(verifier): distinguish blocked target checks"
```

Verify the commit with `git show -s --format='%h %s' HEAD` and
`git status --short`; do not push or open a PR.

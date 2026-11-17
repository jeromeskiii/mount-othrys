# Mount Othrys Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the verified Mount Othrys readiness gaps while preserving fail-closed verification, sandbox boundaries, existing CLI behavior, and the Python Titan production path.

**Architecture:** Extend verification checks with a backward-compatible status field and a pure missing-tool classifier. Normalize legacy adapter results at the workflow boundary, keep aggregate booleans unchanged, and add a dedicated audit-failure event rather than using Node's unhandled `error` event. Remove the arbitrary Python-file cap, align the Make gate with `check-all.sh`, make CI reproducible, and remove the unused native Heracles adapter without changing the CLI's existing Python dispatch.

**Tech Stack:** TypeScript, Vitest, Zod, Python, Bash, GitHub Actions, README documentation.

---

## File map and ownership

- `engine/src/modes/types.ts` — verification status and result types.
- `engine/src/validation/schemas.ts` — serialized verification schema.
- `engine/src/workflow/verifier.ts` — status construction, missing-tool classifier, exhaustive Python discovery.
- `engine/src/workflow/runner.ts` — legacy-check normalization and audit-failure event emission.
- `engine/src/engine/EventBus.ts` — typed `audit:error` event.
- `engine/tests/verifier.test.ts` — focused verifier/classifier/schema tests (new).
- `engine/tests/engine.test.ts` — dry-run, blocked target, Python coverage, and audit failure regressions.
- `engine/src/index.ts` and `engine/src/workflow/index.ts` — public exports for the new verifier type/function.
- `engine/src/adapters/heracles-adapter.ts` — delete unreachable native implementation.
- `engine/src/index.ts` — remove the dead Heracles adapter export.
- `Makefile` — include the distribution entrypoint assertions used by `check-all.sh`.
- `.github/workflows/ci.yml` — immutable action refs, lockfile-aware npm install, explicit prerequisite failures.
- `README.md`, `docs/REMEDIATION-2026-11-17.md`, and `docs/REMEDIATION.md` — document status semantics, audit behavior, and remaining validation limits.
- `docs/superpowers/specs/2026-11-17-mount-othrys-remediation-design.md` — approved design record.

## Acceptance checklist

- [ ] All four verification statuses are represented and validated.
- [ ] Legacy checks without `status` remain accepted and are normalized.
- [ ] Direct missing executables and narrowly recognized missing-tool diagnostics become `blocked` with actionable details.
- [ ] Genuine command failures, policy refusals, timeouts, and no-checks remain `failed`.
- [ ] Dry-run exposes `skipped` while preserving `passed: true`.
- [ ] Python verification checks every eligible `.py` file, including files beyond the old 20-file boundary.
- [ ] Audit persistence failure emits `audit:error` and does not replace the workflow result.
- [ ] `make check` covers the same build-artifact assertions as `check-all.sh`.
- [ ] CI no longer silently ignores prerequisite failures and uses reproducible action/install forms.
- [ ] The unreachable native Heracles adapter is removed; the CLI still lists and dispatches Heracles through Python.
- [ ] README and remaining risks distinguish passed, failed, blocked, skipped, local, simulated, and unverified evidence.
- [ ] Focused tests and the complete gate pass; all skipped/blocked coverage is explicitly reported.
- [ ] Final diff contains no secrets, generated runtime state, or unrelated files.
- [ ] One descriptive local commit is created; no remote operation occurs.

---

### Task 1: Add the verification status contract and classifier tests

**Files:**
- Create: `engine/tests/verifier.test.ts`
- Modify: `engine/src/modes/types.ts:124-133`
- Modify: `engine/src/validation/schemas.ts:42-51`
- Modify: `engine/src/modes/index.ts:1-3`
- Modify: `engine/src/index.ts:1-3`
- Modify: `engine/src/workflow/index.ts:1-5`

- [ ] **Step 1: Add failing tests for status values and compatibility**

Add Vitest coverage for:

```ts
import { describe, expect, it } from 'vitest'
import { validateVerificationResult } from '../src/validation/validators.js'
import { classifyVerificationFailure } from '../src/workflow/verifier.js'

describe('verification status contract', () => {
  it('accepts legacy checks without status', () => {
    expect(validateVerificationResult({
      passed: true,
      checks: [{ name: 'test', passed: true, detail: 'ok' }],
    }).checks[0]).toMatchObject({ name: 'test', passed: true })
  })

  it('accepts blocked and skipped checks', () => {
    expect(validateVerificationResult({
      passed: false,
      checks: [{ name: 'make-check', passed: false, status: 'blocked', detail: 'missing bazel' }],
    }).checks[0]?.status).toBe('blocked')
    expect(validateVerificationResult({
      passed: true,
      checks: [{ name: 'dry-run', passed: true, status: 'skipped', detail: 'not invoked' }],
    }).checks[0]?.status).toBe('skipped')
  })
})

describe('verification failure classification', () => {
  it('blocks a missing direct executable', () => {
    expect(classifyVerificationFailure(['bazel', 'test'], { code: 'ENOENT' })).toBe('blocked')
  })

  it('blocks a known nested missing-tool diagnostic', () => {
    expect(classifyVerificationFailure(['make', 'check'], {
      code: 1,
      stderr: 'bazel not found in PATH (tried bazel, bazelisk)',
    })).toBe('blocked')
  })

  it('keeps a genuine target failure as failed', () => {
    expect(classifyVerificationFailure(['npm', 'test'], {
      code: 1,
      stderr: 'Test Suites: 1 failed, 3 passed',
    })).toBe('failed')
  })
})
```

- [ ] **Step 2: Run the new tests and confirm the intended failures**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/verifier.test.ts
```

Expected: collection fails because `VerificationStatus` and `classifyVerificationFailure` do not yet exist.

- [ ] **Step 3: Add the backward-compatible type and schema**

Define immediately before `VerificationCheck`:

```ts
export type VerificationStatus = 'passed' | 'failed' | 'blocked' | 'skipped'
```

Add `status?: VerificationStatus` to `VerificationCheck`. Add:

```ts
export const VerificationStatusSchema = z.enum(['passed', 'failed', 'blocked', 'skipped'])
```

and `status: VerificationStatusSchema.optional()` to `VerificationCheckSchema`. Export `VerificationStatus` through `modes/index.ts` and `engine/src/index.ts`; export `classifyVerificationFailure` through `engine/src/workflow/index.ts` and `engine/src/index.ts` alongside `runVerifications`.

- [ ] **Step 4: Run the schema tests**

Run the same focused command. Expected: compatibility tests pass; classifier tests still fail because implementation is not present.

### Task 2: Implement verifier status construction, classification, and exhaustive Python coverage

**Files:**
- Modify: `engine/src/workflow/verifier.ts:1-206`
- Modify: `engine/src/workflow/runner.ts:133-191`
- Modify: `engine/tests/verifier.test.ts`
- Modify: `engine/tests/engine.test.ts`

- [ ] **Step 1: Add a single status-to-boolean constructor**

In `verifier.ts`, import `VerificationStatus` and use:

```ts
function makeCheck(name: string, status: VerificationStatus, detail: string): VerificationCheck {
  return { name, status, passed: status === 'passed' || status === 'skipped', detail }
}
```

Use it for command-policy refusal (`failed`), successful commands (`passed`), caught command failures, file checks, and the no-checks fail-closed result.

- [ ] **Step 2: Add the pure failure classifier**

Export:

```ts
export function classifyVerificationFailure(
  argv: string[],
  error: { code?: string | number; stderr?: string; stdout?: string },
): VerificationStatus {
  if (error.code === 'ENOENT') return 'blocked'
  const detail = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
  if (/\bcommand not found\b/i.test(detail)
    || /\bnot found in PATH\b/i.test(detail)
    || /\b(?:bazel|bazelisk) not found\b/i.test(detail)
    || /\btried bazel, bazelisk\b/i.test(detail)) return 'blocked'
  return 'failed'
}
```

The implementation may use `argv[0]` in the blocked detail, but must not classify timeouts, assertions, ordinary non-zero exits, or policy refusals as blocked.

- [ ] **Step 3: Preserve actionable diagnostics for blocked checks**

In the command catch path, retain up to 500 characters of stdout/stderr. For `ENOENT`, name `command.argv[0]`. For other blocked cases, prefix the original output with:

```text
Blocked: required verification tooling is unavailable. Install/configure the missing executable and rerun the canonical target check.
```

Use `makeCheck(command.name, status, detail)`.

- [ ] **Step 4: Remove the Python file-count cap**

Delete the `if (files.length >= 20) return files.slice(0, 20)` early return. Keep the existing exclusions for `.git`, `.venv`, `node_modules`, and `dist`. Preserve relative paths and deterministic traversal; sort directory entries if needed so the generated command and diagnostics are stable.

- [ ] **Step 5: Normalize legacy adapter checks and mark dry-run skipped**

In `runner.ts`, add:

```ts
function normalizeVerificationChecks(checks: VerificationCheck[]): VerificationCheck[] {
  return checks.map(check => ({
    ...check,
    status: check.status ?? (check.passed ? 'passed' : 'failed'),
  }))
}
```

Apply it to adapter results before aggregate verification. Set the dry-run check to `{ name: 'dry-run', passed: true, status: 'skipped', detail: 'Titan execution skipped by explicit request' }`.

- [ ] **Step 6: Add the Python >20 regression test**

Create a temporary target with `pyproject.toml`, 20 valid files named `a00.py` through `a19.py`, and `zz-invalid.py` containing invalid Python. Run `runVerifications` with `sandbox: false` and assert `passed === false` and the `python-compile` check is `failed`. Clean up the temporary directory in `finally`.

- [ ] **Step 7: Add blocked workflow regression coverage**

Add an engine test using a custom `make check` target that emits the Bazel/Bazelisk missing-tool diagnostic and exits 1. Assert:

```ts
expect(result.verification.passed).toBe(false)
expect(result.status).toBe('failed')
expect(result.verification.checks).toEqual([
  expect.objectContaining({ status: 'blocked', passed: false }),
])
expect(result.verification.checks[0]?.detail).toContain('unavailable')
```

- [ ] **Step 8: Run focused verification tests**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/verifier.test.ts tests/engine.test.ts
```

Expected: all focused tests pass.

### Task 3: Make audit failures observable without changing workflow outcomes

**Files:**
- Modify: `engine/src/engine/EventBus.ts:4-15`
- Modify: `engine/src/workflow/runner.ts:216-235`
- Modify: `engine/tests/engine.test.ts`

- [ ] **Step 1: Add the typed audit error event**

Add an `audit:error` event payload to `EngineEvents`:

```ts
'audit:error': { error: Error; action: string; runId?: string }
```

Do not use the EventEmitter-reserved `error` event for this diagnostic.

- [ ] **Step 2: Emit audit failures from `audit()`**

Replace the silent catch with construction of an `Error` and:

```ts
this.eventBus?.emit('audit:error', {
  error: auditError,
  action,
  ...(runId ? { runId } : {}),
})
```

Do not throw from this catch; the workflow result and original failure remain authoritative.

- [ ] **Step 3: Add the regression test**

Create an `AuditTrail` stub whose `append()` rejects. Supply it with an `EventBus`, run a fake adapter, subscribe to `audit:error`, and assert the workflow still returns its normal result while at least one audit error event contains the failed action.

- [ ] **Step 4: Run focused audit tests**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/engine.test.ts tests/auditTrail.test.ts
```

Expected: all tests pass.

### Task 4: Align gates and CI reproducibility

**Files:**
- Modify: `Makefile:12-15`
- Modify: `.github/workflows/ci.yml:21-30,69-80,97-110,125-137,231-240`
- Modify: `engine/tests/buildContract.test.ts` only if the existing build-contract assertion needs to cover the Make target.

- [ ] **Step 1: Add the distribution assertions to the Make build target**

After the three package builds in `Makefile`, add the same checks as `check-all.sh`:

```make
	cd heracles && node --input-type=module -e "await import('./dist/index.js')"
	[ -f engine/dist/cli.js ] || { echo "✗ engine/dist/cli.js missing after build"; exit 1; }
```

Keep the existing package build order.

- [ ] **Step 2: Make npm CI installs lockfile-aware**

Use `npm ci --include=dev --no-audit --no-fund` in each workflow job with a committed lockfile. Preserve the package-specific working directories and cache paths.

- [ ] **Step 3: Pin GitHub Actions to immutable SHAs**

Replace each `actions/checkout@v4`, `actions/setup-node@v4`, `actions/setup-python@v5`, and equivalent mutable action reference with a full commit SHA and retain the release tag as a comment for maintainability.

- [ ] **Step 4: Remove silent prerequisite failures**

In the Python Titans job, replace each `pip install -e ../<titan> --no-deps || true` with an explicit install sequence that fails on error. Keep the existing fallback only for the Titan's own optional dev extras if it still has a documented reason and ensure the fallback's first failure is reported.

- [ ] **Step 5: Run shell syntax and gate-parity checks**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys"
bash -n check-all.sh scripts/*.sh
make build
```

Expected: build artifacts and CLI entrypoint checks pass.

### Task 5: Remove the unreachable native Heracles adapter surface

**Files:**
- Delete: `engine/src/adapters/heracles-adapter.ts`
- Modify: `engine/src/index.ts:34-37`
- Modify: `engine/tests/router.test.ts:1-80` to assert the registry keeps Heracles Python-wired.

- [ ] **Step 1: Confirm no production or test import remains**

Run:

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys"
rg "HeraclesAdapter|heracles-adapter" engine heracles themis
```

Expected: only the export/import sites intended for removal are found.

- [ ] **Step 2: Remove the dead adapter export and source file**

Delete the unused native implementation and its barrel export. Do not change `modes/heracles.ts`, which remains Python-backed, or the `buildAdapters` Python dispatch branch.

- [ ] **Step 3: Add a production-path assertion**

In `engine/tests/router.test.ts`, assert that `getTitan('heracles')` has `adapterType: 'python'` and `pythonModule: 'talos'`. Keep the test independent of provider credentials.

- [ ] **Step 4: Run the engine package tests**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npm test -- --run
```

Expected: all engine tests pass.

### Task 6: Update README and remediation risks

**Files:**
- Modify: `README.md:255-321`
- Modify: `docs/REMEDIATION-2026-11-17.md` remaining-risk section.
- Modify: `docs/REMEDIATION.md` if its status vocabulary or gate claims need alignment.

- [ ] **Step 1: Document verification status semantics**

State that checks expose `passed`, `failed`, `blocked`, or `skipped`; `blocked` is not a passing fallback and keeps aggregate verification unsuccessful; `skipped` is only used for intentional providerless dry-run execution.

- [ ] **Step 2: Document audit diagnostics and complete Python coverage**

State that audit persistence failures emit an `audit:error` diagnostic without changing the workflow result, and that default Python compilation covers all eligible files rather than a fixed sample.

- [ ] **Step 3: Correct gate-equivalence language and remaining limits**

Either make the README's `make check` equivalence claim true through Task 4 or document any intentional difference. Retain the explicit limitation that full gate execution does not prove live provider-backed agent behavior without credentials/local service.

- [ ] **Step 4: Run documentation-sensitive tests**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys/engine"
npx vitest run tests/routingTable.test.ts tests/buildContract.test.ts
```

Expected: all documentation-contract tests pass.

### Task 7: Complete validation, diff review, and local commit

**Files:**
- No additional source files; only files from Tasks 1-6 may be staged.

- [ ] **Step 1: Run the full repository gate**

```bash
cd "/Volumes/Vault 1/3uilds/mount-othrys"
bash check-all.sh
```

Record build, typecheck, test, parity, security, prose, and boundary results separately. Any unavailable live provider path is `BLOCKED` or `NOT RUN`, never a pass.

- [ ] **Step 2: Review repository state and diff**

```bash
git status --short --branch
git diff --check
git diff --stat
```

Inspect the complete diff. Confirm no `.env`, key, token, generated `.venv`, `.sisyphus` runtime state, or unrelated files are staged. Confirm the pre-existing untracked plan/design files are included only if they are part of this approved remediation record.

- [ ] **Step 3: Run a focused secret scan over the outgoing diff**

```bash
git diff --cached -- . ':!package-lock.json' | grep -n -E 'AKIA[0-9A-Z]{16}|BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|sk-[A-Za-z0-9]{20,}|api[_-]?key[[:space:]]*[:=]' || true
```

Treat any real credential-shaped match as a blocker; do not commit it.

- [ ] **Step 4: Stage only the approved files and commit**

Use a focused commit:

```bash
git add engine/src engine/tests Makefile .github/workflows/ci.yml README.md docs/REMEDIATION.md docs/REMEDIATION-2026-11-17.md docs/superpowers/specs/2026-11-17-mount-othrys-remediation-design.md docs/superpowers/plans/2026-11-17-mount-othrys-remediation.md

git commit -m "fix: close mount othrys verification gaps"
```

Do not push, create a PR, or modify remote state.

- [ ] **Step 5: Verify the final commit state**

```bash
git status --short --branch
git show --stat --oneline --decorate HEAD
```

Expected: the commit exists locally, the working tree contains no unintended staged or generated files, and no remote operation was performed.

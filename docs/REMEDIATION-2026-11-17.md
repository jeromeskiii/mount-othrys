# Runtime Remediation — 2026-11-17

**Baseline:** `5db3d18` (`main`, as found)
**Scope:** the runtime findings from the initial project evaluation, P0 and P1.

Every item below was reproduced before the change and re-verified after it, against a
live provider and the real sandbox. The evidence is the command and its result, not an
inspection of the source.

---

## R-1 — Iapetus could not run at all (High)

**Evidence before.** `ask --titan iapetus` exited 1 with
`BadRequestError: 400 - max_tokens is too large: 48000. This model supports at most 16384`.

**Root cause.** `othrys/src/othrys/llm.py` clamped `self.config.max_tokens` to the provider
ceiling in `__init__`, but `call()` computed `effective_max = max_tokens or self.config.max_tokens`.
An explicit `max_tokens` argument therefore bypassed the clamp, and `iapetus/src/iapetus/cli.py`
passes its own default of 48 000 on every call.

**Change.** The configured value is now the ceiling for every request. `_effective_max()`
applies it in `call()` and in both agent loops.

**Verification.** `ask --titan iapetus` exits 0 and returns a full risk analysis.
Regression test: `othrys/tests/test_llm_limits.py`.

---

## R-2 — Kronos could not dispatch any work (High)

**Evidence before.** `ask --titan kronos` exited 1 with empty stdout and empty stderr.

**Root cause.** The Seatbelt profile in `othrys/src/othrys/sandbox.py` denies the network, and
`kronos/src/kronos/cli.py` runs every dispatched worker through `run_isolated`. The worker could
not reach the model provider. The child's stderr was captured and discarded, so the failure was
silent. The same defect affected the delegation path in `talos/src/talos/cli.py`,
`talos/src/talos/titan_router.py` and `talos/src/talos/orchestrator.py`.

**Change.** `run_isolated` takes `allow_network`, which defaults to False. The five nested
dispatch sites opt in; the verifier, the sandbox runner and the model's `bash` tool keep denying
the network. Dispatched workers now forward stdout and stderr, so a nested failure is visible
instead of a bare exit code. Kronos also emits one JSON document in `--json` mode.

**Verification.** `ask --titan kronos` exits 0 and returns the dispatched worker's answer.
Regression test: `othrys/tests/test_sandbox_network.py`, which also proves that allowing the
network does not relax the filesystem boundary.

---

## R-3 — The `humanizer` provider was inert and broke the install (Medium)

**Evidence before.** `config set provider humanizer` was accepted, then `ask --titan talos`
exited 1 with `RuntimeError: Unsupported LLM provider: humanizer`, while the native advisor
silently kept using the hosted API.

**Root cause.** `othrys/src/othrys/llm.py` knew only `anthropic` and `openai`, and
`engine/src/adapters/themis-adapter.ts` always constructed the hosted client.

**Change.** The `humanizer` provider now addresses a local llama-server through its
OpenAI-compatible API, reusing the existing client and agent loop. `OpenAIProvider` no longer
requires a credential for a loopback endpoint, and only the selected provider's credential
reaches a worker. `OTHRYS_HUMANIZER_URL` and `OTHRYS_HUMANIZER_MODEL` move the endpoint and
name the model.

**Verification.** With a local server on `127.0.0.1:8080`, `ask --titan themis` and
`ask --titan talos` both exit 0 and the server receives the request.
Regression tests: `othrys/tests/test_humanizer_provider.py`,
`engine/tests/themisProviderSelection.test.ts`.

---

## R-4 — A moved checkout broke every cross-Titan import (Medium)

**Evidence before.** `ask --titan iapetus` failed with `ModuleNotFoundError: No module named
'atlas'` because the editable installs in the virtual environments pointed at a path that no
longer existed.

**Root cause.** `pip install -e` records absolute paths, and the engine set the worker's
`PYTHONPATH` to only the running Titan and the shared library, so a sibling import resolved
solely through the editable install.

**Change.** The worker path now lists every Titan's `src` directory. `setup.sh` derives its
root from `BASH_SOURCE` and verifies after installing that each Titan can import its
dependencies, failing loudly rather than deferring the failure to a run.

**Verification.** `verify_python_install` passes for all five Titans and fails for a missing
one. Regression test: `engine/tests/workerPathIsolation.test.ts`.

---

## R-5 — The local gate was weaker than CI (Medium)

`make check` did not run the two cross-language parity gates that CI runs. Both are now part of
`make check` and of `check-all.sh`. `docs/CI-GUARDRAIL.md` no longer claims the two are
identical in the wrong direction.

---

## R-6 — Checks that asserted nothing (Medium)

| Finding | Change |
|---|---|
| `engine/tests/policyDeclaration.test.ts` compared the policy file to itself | The test now asserts that the gate leaves the declaration untouched and that the restore works |
| `othrys/tests/test_prompts_slop.py` passed when the audit reported `NOT RUN` | It now skips, so a missing linter is reported as blocked rather than as a pass |
| The CI security-posture job was green with no Jarvis installed | The job now emits a warning that names what it did not verify |
| The boundary trials skipped on Linux and the runner counted a skip as a pass | The probes ask whether a sandbox is available rather than which platform they are on, and the runner fails when a probe does not run. CI installs bubblewrap |
| The `~/.ssh` probe passed on a machine with no `~/.ssh` | The probe now runs against a throwaway `HOME` with a real protected file and asserts the denial text |
| The policy gate ignored a Titan the declaration names but the engine does not enforce | The gate now reports that drift |
| The parity gate reported the file's line count as its case count | It reports the real number, 26 |

---

## R-7 — The shared library was not type checked (Medium)

`othrys` holds the sandbox, the command policy and the tool dispatcher, and it had no strict
configuration. It now passes `mypy --strict` and is checked under those settings by
`check-all.sh`, by `make check` and by CI.

---

## R-8 — A planner could not be continued from the CLI (Medium)

`ask --titan coeus` returned an intermediate state and said only "Titan returned an intermediate
workflow state". It now names the draft and the command that continues it.

---

## Verification remediation — status and evidence semantics

The verification boundary reports four statuses: `passed`, `failed`, `blocked`, and `skipped`.
Legacy checks without a status remain valid and normalize to `passed` or `failed`. Unavailable
executables and narrowly recognized missing-tool diagnostics are `blocked`, while blocked and
skipped checks both retain `passed: false`. Ordinary command failures, timeouts, policy refusals,
and empty verification sets remain `failed`. An explicit providerless dry run may complete as a
workflow, but it does not claim that Titan execution or verification passed.

Target verification results now carry optional provenance: canonical workdir, Git HEAD or an
explicit unavailable reason, clean/dirty worktree state, UTC capture time, recognized tool versions,
SHA-256 hashes for recognized lockfiles, and each requested command with its guarded argv
(or a null argv when policy refuses it). The field remains optional so older journal records
continue to validate. The record omits changed paths and file contents. The lockfile scan covers
the target root and workspace directories up to three levels deep, skips vendored and build trees,
and refuses a path that resolves outside the target root; lockfiles below that depth are not
included, and tool versions cover known top-level commands and paired runtimes rather than every
nested dependency.

Toolchain provenance also covers the tools a target's build files name. The verifier reads the
target's build configuration, keeps the recognized tool names it finds, and records their versions
alongside the tools the verification itself ran. The record says what the configuration declares,
not what a build executed.

Worker egress is now an explicit policy. `OTHRYS_WORKER_NETWORK=deny` runs the worker without
network access, which the platform sandbox enforces; the effective posture is recorded with the run.
The default keeps egress, because provider calls need it. The sandbox cannot narrow egress to the
provider endpoint on any supported platform, so the residual risk stays for runs that allow egress.

## Audit checkpoint — a copy of the chain outside the target

The hash-chained trail inside the workdir proves that nobody edited it in place. It cannot prove
that nobody replaced the whole file and recomputed the chain, because a recomputed chain is as
self-consistent as the original one.

Every audit entry is now also copied to a checkpoint under `~/.mount-othrys/audit-checkpoints/`,
keyed by the target path. The copy sits outside the target workdir, so rewriting the target's
trail cannot change it. `mount-othrys audit-verify` compares the two and exits non-zero when they
disagree, naming the entry where they diverge.

**Evidence.** `engine/tests/auditCheckpoint.test.ts` replaces a trail with a recomputed chain that
passes the trail's own verification, and the comparison reports the divergence at the changed
entry; a trail cut short is reported as holding fewer entries than the checkpoint. The CLI path
is covered by `engine/tests/auditVerifyCli.test.ts`.

The checkpoint is a copy on the same account, so it raises the cost of a rewrite rather than
making one impossible. `OTHRYS_AUDIT_CHECKPOINT=off` turns the copy off for a run that must not
write outside its workdir.

For stronger separation, configure `OTHRYS_AUDIT_S3_BUCKET` and
`OTHRYS_AUDIT_S3_RETENTION_DAYS`. The S3 anchor writes one object per entry with
`If-None-Match: *` and Object Lock `COMPLIANCE` retention; the first write also seeds any
pre-existing local trail. `audit-verify` checks the anchored sequence and record hashes. Require an
Object Lock-enabled, versioned general-purpose bucket and IAM/bucket policies that prevent object
deletion and delete-marker creation. Grant `s3:PutObjectRetention` along with the Put/Get/List
permissions. Object Lock protects retained versions, not a newly written
version or delete marker at the same key. Retention is finite and must match the operator's policy.
AWS credential and region resolution use the standard SDK chain, with an optional explicit region.
The anchor is opt-in; an S3 write failure emits `audit:error` and does not abort a workflow, while
verification reports missing, incomplete, divergent, or unreachable remote state as invalid.

Default Python compilation now discovers every eligible `.py` file under the target, excluding
only the existing tool and build directories. It no longer stops after a fixed sample. Audit
persistence failures remain non-fatal to the workflow and emit the dedicated `audit:error` event
instead of using Node's reserved unhandled `error` event. The existing Python-backed Heracles
path remains authoritative; the unused native adapter surface was removed.

The Make build target now checks the same distribution entrypoints as `check-all.sh`. CI uses
immutable action references, lockfile-aware npm installs, and explicit prerequisite failures.
These changes improve deterministic evidence but do not add provider credentials or live-model
coverage to the local gate.

## Follow-up — the named next action and the adjacent hardening

### F-1 — The blocked-tool list is now declared and checked

`.suit/policy.yaml` stated the granted tools and the writable roots but not the
blocked tools, so a Titan's capability statement was only half declared. The
declaration now carries `titan_tool_blocked`, the gate compares it against the
engine's registry, and the gate also refuses a boundary where a tool is both
blocked and granted.

**Evidence.** The gate reports `PASS: declared policy matches the enforced boundary
(169 lines declared)`. Two negative controls: dropping one entry from the
declaration fails the gate with `titan_tool_blocked.themis`, and adding `read`
to Atlas's blocked list fails it with `titan atlas: 'read' is both blocked and
granted`. Regression test: `engine/tests/policyDeclaration.test.ts`.

The blocked list remains descriptive. The enforced boundary is still
`titan_python_tools`.

### F-2 — More kernel ceilings

The sandbox set `RLIMIT_CPU` and `RLIMIT_FSIZE` and nothing else. It now also
requests `RLIMIT_NPROC` (`OTHRYS_MAX_PROCESSES`) and `RLIMIT_AS`
(`OTHRYS_MAX_ADDRESS_SPACE_BYTES`), and the duplicated limit logic in the
Seatbelt and bubblewrap paths is now one resolver and one applier.

**Evidence.** `run_isolated` with `OTHRYS_MAX_PROCESSES=1` makes the worker's
`fork()` fail with `EAGAIN`; the same command without the ceiling forks
successfully. macOS refuses to lower `RLIMIT_AS`, so a refused ceiling is
skipped instead of failing the run — Linux is where `RLIMIT_AS` bites.
Regression tests: `othrys/tests/test_sandbox_limits.py`.

---

## F-3 — The Stop-Slop gate now reaches the engine

The gate read the four Python prompt modules, the two native prompt files and
the root documentation. The engine's own prose was outside it, so the Titan
descriptions, the system prompts, the CLI help and the error messages could
drift into the writing the rulebook rejects.

**The obstacle.** A prose linter reads TypeScript as prose: `finally` and
`readonly` come back as adverbs, an array literal comes back as a staccato
sentence, and `127.0.0.1:8080` comes back as three fragments. Linting the
engine's source directly reported the syntax, not the writing.

**The change.** `scripts/lint-engine-prose.mjs` renders each engine source file
as prose: comments and string literals become prose, everything else becomes a
blank line, and the line count stays the same, so a finding points at the
exact source line it belongs to. The gate lints that rendering.

**The change to the writing.** Ninety-three violations, all real prose, fixed
across twenty files: the Titan descriptions lost their em dashes, the prompts
and comments lost their adverbs and passive constructions, and the CLI and
error messages were reworded.

**Evidence.** Injecting an em dash and an adverb into a Titan description makes
the gate fail with the exact source line:

```
engine/src/modes/talos.ts:11:24: [em-dash] em dash: Fast default execution — ...
engine/src/modes/talos.ts:11:37: [adverb] adverb: ... classifies quickly, ...
```

Two test assertions moved with the wording they pin: the provider's missing-key
error and the worker's empty-output detail. Neither assertion was weakened.

**Regression tests:** `engine/tests/engineProseExtraction.test.ts`.

---

## F-4 — The Stop-Slop gate now reaches the Python packages

The Python side had the same blind spot as the engine, with the same cause:
`finally` is a keyword that a prose linter reads as an adverb, and a list of
trigger phrases reads as a staccato sentence.

**The change.** `scripts/lint-python-prose.py` renders each Python source file
as prose. It uses `tokenize`, so the quoting rules come from the language
itself rather than from a regex. Comments, docstrings and string literals
become prose; everything else becomes a blank line; the line count stays the
same, so a finding points at the exact source line.

Two rules keep it honest. A line that holds several prose fragments is a
collection rather than a sentence, so the trigger-phrase lists in
`talos/classifier.py` do not read as prose the author never wrote. A line that
holds one prose literal beside some tokens still reads as the sentence it is,
so `description="..."` next to `prog="atlas"` stays covered.

**The change to the writing.** Thirty-seven violations, all real prose, fixed
across nineteen files: the CLI descriptions and the Kronos registry's Titan
descriptions lost their em dashes, and the docstrings lost their adverbs and
passive constructions. The package metadata in the six `pyproject.toml` files
was aligned with the CLI descriptions it mirrors.

**Evidence.** Injecting an em dash into a Python comment makes the gate fail
with the exact source line:

```
othrys/src/othrys/config.py:6:19: [em-dash] em dash: the default model — used everywhere
```

**Regression tests:** `othrys/tests/test_python_prose_extraction.py`.

---

## F-5 — The Stop-Slop gate now runs in CI

The stop-slop gate was the only check in `check-all.sh` that never ran in CI,
because the rulebook lives in another repository. That repository published no
release of the linter: `main` carried only `scripts/verify.sh`, and the linter
itself existed on an unpublished branch. A gate that only runs on one machine is
not a gate.

**The change.** The linter is vendored as a pinned snapshot under
`vendor/stop-slop`, with the MIT licence and a `PROVENANCE.md` that records the
upstream commit, the date, and how to refresh the copy. The upstream project
remains the source of truth for the rulebook; the vendored copy is a version
that this repository can check against.

The gate searches for a linter in a fixed order and prints the one it used:
`$STOP_SLOP_LINT`, then a sibling checkout, then the vendored copy. CI pins
`STOP_SLOP_LINT` to the vendored copy, so a CI run and a local run against that
copy check the same rules, and a local run that picks up a newer upstream is
visible in the log rather than silent.

A new `stop-slop` CI job runs the gate with no network access and no secret.

**Evidence.** The gate runs on a checkout with no sibling stop-slop and no
environment variable, and reports the linter it used:

```
linter: <repo>/vendor/stop-slop/scripts/lint.py
PASS: stop-slop audit passed (10 target files + engine and Python prose, 0 violations)
```

With the vendored copy removed the gate says `NOT RUN` rather than passing a
check it did not run. The pytest mirror now executes instead of skipping, so the
gate is no longer a no-op in any environment.

---

## Residual risks

- Worker processes run under Seatbelt/bubblewrap with per-Titan write roots and a filtered
  environment. Provider calls require network access, which is not endpoint-restricted; the sandbox
  also permits broad reads beyond its protected paths. Workers can load a workdir-local `.env`.
  Use trusted worker installations and workdirs.
- Verification records do not yet bind checks to a target Git revision or toolchain, and the local
  audit hash chain has no external checkpoint against a full rewrite and recomputation.
- The root npm command surface makes setup, self-check, smoke, and boundary trials
  repeatable, but `npm run smoke` skips live provider execution when no credential
  or local Humanizer server is configured. Providerless smoke therefore cannot detect
  provider, prompt, or Titan-response regressions.
- Runs against a target project intentionally create durable evidence under
  `<workdir>/.sisyphus/` (`runs/` and `audit.jsonl`); this is expected harness state,
  not a claim that the target itself was left byte-for-byte unchanged.
- The Stop-Slop gate now reaches the engine's prose and the Python packages'
  prose through extractors, and runs in CI against the linter pinned under
  `vendor/stop-slop`. The package READMEs and the `.toml` metadata stay
  outside the gate, and a newer upstream rulebook only reaches this repository
  when the pinned copy is refreshed.
- The Python command guard implements no blocked-pattern list, so the parity fixture covers only
  the cases it lists.
- The Linux bubblewrap path is covered by the trial runner's availability check and by the CI
  install step, but it has not been executed on a Linux machine in this pass.
- `atlas design` still writes a canned plan with one hardcoded task rather than designing.
- `HumanizerProvider` (the prose rewriter), `FilePlanStore` and `engine/src/validation/`
  remain unconnected to a command path.

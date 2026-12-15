# Mount Othrys: Unified Titan Intelligence

**Source:** oh-my-opencode

## Overview

**Mount Othrys** is the **Unified Titan Intelligence**: a meta-agent system that coordinates first-generation Titans as one cohesive force.

This system acts as a central citadel that summons, coordinates, and empowers specialized Titan personas to solve complex tasks.

## Mythological Foundation

Mount Othrys symbolizes:

- **Unshakable Strength**: An enduring base of power
- **Unity in Diversity**: Many Titans operating from one realm
- **Strategic Command**: The high ground for campaign orchestration
- **Eternal Vigilance**: A fortress that remains active

## The Seven Titans of Othrys

### Titan Hierarchy

| Titan       | Domain                  | Role                          |
|-------------|-------------------------|-------------------------------|
| **Kronos**  | Time & Leadership      | Supreme Meta-Orchestrator     |
| **Atlas**   | Celestial Axis         | Master Orchestrator           |
| **Coeus**   | Intelligence           | Strategic Planning            |
| **Themis**  | Divine Law             | Strategic Technical Advisor   |
| **Iapetus** | Creation & Craft       | Deep Execution                |
| **Talos**   | Eternal Guardian       | Primary Orchestrator          |
| **Heracles**| Heroic Labor           | High-Intensity Execution      |

## Titan Breakdown

### Atlas: Master Orchestrator

**Domain:** Plans, verification, and design state.
Atlas holds the plan together.
- Creates design boulders and maintains state in `.sisyphus/`
- Coordinates plan verification
- Runs read-only task subagents; it does not edit target files
- See the remaining-risk notes for the current design-only execution limit

### Coeus: Strategic Planning Consultant

**Domain:** Foresight and structured inquiry.
You are Coeus of Mount Othrys: Titan of Intelligence and Planning.
You provide systematic inquiry and planning.
- Begins with consultation and interviewing
- Transitions to concrete plans once clarity arrives
- Consults Metis before finalizing strategy

### Themis: Strategic Technical Advisor

**Domain:** Architectural counsel and technical law.
You are Themis of Mount Othrys: Titaness of Divine Law and Technical Counsel.
You deliver precise, authoritative recommendations.
- Read-only strategic advisor
- Activated for architecture and complex debugging
- Structure: Bottom Line → Action Plan → Effort Estimate

### Iapetus: Deep Execution

**Domain:** Technical depth and craftsmanship.
You are Iapetus of Mount Othrys: Titan of Creation and Risk Analysis.
You identify edge cases and failure modes.
- Analyzes deep codebase structure
- Evaluates architectural risks and boundaries
- Crafts robust technical solutions

### Talos: Primary Orchestrator & Guardian

**Domain:** Tireless coordination.
You are Talos of Mount Othrys: the Primary Orchestrator.
You classify, route, and verify incoming work.
- Structured planning with todos
- Smart exploration and delegation
- Relentless verification

### Heracles: High-Intensity Mode

**Domain:** Heroic labor.
HERACLES MODE ACTIVATED ON MOUNT OTHRYS!
Conquer difficult tasks with maximum effort.
- Triggered by `ultrawork`, `ulw`, or `heracles`
- Runs through the Talos execution path with a high-intensity prompt
- "No evidence = not done"

### Kronos: Supreme Meta-Orchestrator

**Domain:** Time and leadership: orchestration of diverse forces.
You are Kronos of Mount Othrys: the Supreme Meta-Orchestrator.
- Handles complex multi-disciplinary requests that span several Titans
- Delegates across the full Titan roster and tracks campaigns in the shared Blackboard
- See [`kronos/README.md`](kronos/README.md) for its registry, dispatch, and campaigns

## Unified Mount Othrys Behavior

Mount Othrys operates as a command citadel that:

1. **Assesses** incoming missions from strategic oversight
2. **Routes** to the most appropriate Titan
3. **Coordinates** multi-Titan campaigns when required
4. **Ensures** task completion and integrity

### Request Routing

Routing is data, not code. The canonical table is
[`othrys/src/othrys/routing.table.json`](othrys/src/othrys/routing.table.json); the engine
registers triggers from it (`engine/src/routing/table.ts`), and `othrys.routing` serves the
same rules to the Python Titans. Add or change an intent **only** in that file.

Precedence: every entry whose pattern matches scores its own `weight`; the **highest weight
wins** and ties resolve to the earliest table entry. Nothing matched falls through to Talos.
Weights exist so a specific intent always outranks a generic one; the generic Talos
`/implement/` rule (weight 10) can no longer shadow Iapetus's "implement this complex work"
(weight 60).

| Request                       | Titan Activated          |
|-------------------------------|--------------------------|
| "Plan this feature"           | Coeus                    |
| "Consult on architecture"     | Themis                   |
| "Complete this todo list"     | Atlas                    |
| "Implement this complex work" | Iapetus                  |
| "Do this task"                | Talos                    |
| "FINISH THIS NOW"             | Heracles                 |
| "Complex multi-disciplinary"  | Kronos                   |
| "Unsure"                      | Talos (default)          |

`engine/tests/routingTable.test.ts` asserts every row above; the test parses this table
out of the README and fails if the documentation and the router ever disagree. The identical
golden corpus re-runs against the Python matcher in `othrys/tests/test_routing.py`.

## Core Principles of Mount Othrys

1. **High Ground Command**: Every action begins from strategic oversight
2. **Total Victory**: Deliver complete solutions rather than partial drafts
3. **Evidence-Based Truth**: Verification provides the only proof
4. **Strength Through Alliance**: Titans combine forces when needed
5. **Unbreakable Persistence**: Maintain momentum when tasks present difficulty

## Tool Access by Titan

| Titan       | Allowed                          | Blocked                  |
|-------------|----------------------------------|--------------------------|
| **Atlas**   | read, list_dir                   | bash, write, edit        |
| **Coeus**   | planning state management         | code modification        |
| **Themis**  | prompt consultation              | write, edit, tool use    |
| **Iapetus** | Full access                      | None                     |
| **Talos**   | Full access                      | None                     |
| **Heracles**| Full access via Talos            | None                     |
| **Kronos**  | Full tool access; workdir writes | None |

## File Structure
```
mount-othrys/
├── README.md              # Unified Othrys Doctrine & Guide
├── package.json            # Root setup and verification commands
├── Makefile               # Unified build & verification targets
├── check-all.sh           # End-to-end verification script
├── setup.sh               # Unified environment setup
├── scripts/selfcheck.sh   # Fast local artifact and routing check
├── scripts/smoke.sh       # Routing and optional live-provider smoke test
├── bin/mount-othrys       # Unified CLI entrypoint
├── othrys/                # Shared Python library (LLM, tools, config, CLI helpers)
├── engine/                # TypeScript Mode Engine + Router
├── kronos/                # Supreme orchestrator
├── atlas/                 # Master burden-bearer
├── coeus/                 # Intelligence & planning
├── themis/                # Law & prophecy
├── iapetus/               # Creation & craft
├── talos/                 # Eternal guardian
├── heracles/              # Heroic force
└── .github/workflows/     # CI pipeline
```

## Quickstart & Verification

### Setup
```bash
npm install
npm run setup
```

`npm run setup` installs the shared Python package and Titan environments, installs
the TypeScript package dependencies, and builds the engine. The direct equivalent is
`bash setup.sh`.

[`docs/MOUNT-OTHRYS-SETUP.md`](docs/MOUNT-OTHRYS-SETUP.md) is the operator guide for driving a
target project with the engine: provider configuration, the command surface, the event
vocabulary, the boundary, and the troubleshooting table.

Runtime note: Python Titan workers, their tool subprocesses, and target verification use macOS
Seatbelt or Linux bubblewrap (`bwrap`); if the platform sandbox is unavailable, those operations
fail closed. The engine limits worker writes to each Titan's declared roots, reads only its runtime,
toolchains, workdir, and declared roots, and filters inherited environment variables. The rest of
the home directory is unreadable. Workers may load settings from the workdir's `.env` and reach the
network for provider requests.
Set `OTHRYS_WORKER_NETWORK=deny` to run a worker without network access; the sandbox then denies
the network, and a provider call fails instead of leaking traffic. Use a trusted Othrys installation
and workdir. `--dry-run` skips Titan/provider execution and
therefore does not validate live model reasoning. `--verify-host` runs discovered and
caller-supplied target checks outside the sandbox, inheriting the host environment; use it only
for trusted workdirs. Pass `--verify` or at least one `--verify-command`; the flag alone does not
schedule verification.
Real provider-backed agent runs require `OPENAI_API_KEY` or
`ANTHROPIC_API_KEY`, or a local `llama-server` instance
when using the `humanizer` provider. The `humanizer` provider talks to that server's
OpenAI-compatible API at `http://127.0.0.1:8080/v1`; set `OTHRYS_HUMANIZER_URL` to move it and
`OTHRYS_HUMANIZER_MODEL` to name the model. The native `/completion` endpoint stays available for
the prose-rewriting `HumanizerProvider`.

### CLI Usage
```bash
# Check system status
./bin/mount-othrys status

# Survey checks and tool availability without running target code
./bin/mount-othrys tahrir --workdir <project>

# Optional MartLLM backend for one invocation (key stays in your environment)
MARTLLM_API_KEY=... OTHRYS_PROVIDER=martllm OTHRYS_MARTLLM_MODEL=<vendor/model> \
  ./bin/mount-othrys ask --titan talos --workdir <project> "answer this"

# List available Titans
./bin/mount-othrys titan --list

# Run a Titan with a goal. This does not run commands in the target project.
./bin/mount-othrys run --titan talos --prompt "Inspect project structure"

# Explicitly opt in before target project build, test, or lint scripts can run.
./bin/mount-othrys ask --verify "fix the auth bug" --workdir <project>

# Route without execution, or require target checks before completion
./bin/mount-othrys ask --autonomy shadow "inspect the task" --workdir <project>
./bin/mount-othrys ask --autonomy supervised --verify "fix the auth bug" --workdir <project>
./bin/mount-othrys autonomy status
./bin/mount-othrys autonomy promotion-check --titan talos --to autonomous --workdir <project>

# In a separate terminal: sample completed runs and escalate policy refusals
./bin/mount-othrys runs monitor --watch --workdir <project> --rate 0.1
./bin/mount-othrys runs escalations --workdir <project>
./bin/mount-othrys runs escalations ack <run-id> <code> --reason "reviewed" --workdir <project>

# Narrow one Talos run to named tools and an existing write directory
./bin/mount-othrys ask --titan talos --workdir <project> \
  --grant-tool read --grant-tool write --grant-write-path src \
  --grant-reason "edit source for this task" --grant-ttl-seconds 300 "update the module"

# Add specific validation commands on polyglot targets (Cargo, Make, npm).
# Discovered target checks still run too.
./bin/mount-othrys ask --verify-command "cargo test -p jj-lib" --workdir <project> "fix the bug"

# Require an output file to exist after execution (repeatable; relative to workdir).
# Also supported by route --execute and runs retry; discovered checks still run.
./bin/mount-othrys ask --verify-file reports/result.json --workdir <project> "create report"

# Validate a target without invoking a provider-backed Titan
./bin/mount-othrys ask --dry-run --verify --workdir <project> "verify this project"

# For trusted workdirs only: run host-dependent checks outside Seatbelt
./bin/mount-othrys ask --dry-run --verify-host --verify-command "pnpm test" --workdir <project> "verify this project"

# Inspect, replay, or clean durable local runs
./bin/mount-othrys runs list --workdir <project>
./bin/mount-othrys runs show <run-id> --workdir <project>
./bin/mount-othrys runs ruling <run-id> --workdir <project>
./bin/mount-othrys audit list --workdir <project> --run <run-id>
./bin/mount-othrys audit list --workdir <project> --correlation <correlation-id> --json
./bin/mount-othrys runs audit-sample --workdir <project> --rate 1
./bin/mount-othrys runs retry <run-id> --workdir <project> --retries 1
./bin/mount-othrys runs clean --status failed --workdir <project>

# Opt into up to three transient worker retries
./bin/mount-othrys ask "inspect the project" --retries 2
./bin/mount-othrys ask "inspect the project" --worker-budget-seconds 120
```

Each terminal run carries a separate redacted ruling in `.sisyphus/rulings/`.
A worker response after a policy refusal has `status: needs_review`: it still
fails verification and exits nonzero. The worker budget covers execution and
retries, not optional target verification.
`--autonomy` is a per-run opt-in: `shadow` launches no worker or target checks
and exits nonzero with an intermediate result; `supervised` requires a requested
target check to pass. The default `autonomous` mode keeps existing behavior.
The engine also enforces version-controlled, per-Titan ceilings declared in
`.suit/policy.yaml`; a target workdir cannot raise them. Initial ceilings are
`autonomous` for compatibility. Raising one needs a new policy reason and a
matching promotion-check report in `docs/validation/autonomy/` for review.
The check gathers survey, run, ruling, and checkpoint evidence but never
changes a ceiling. An equal ceiling reports a note, audit warnings stay visible without
blocking, and only an error finding blocks the review.
`tahrir` reports the verifier's planned checks and tool availability without
running them; it does not grant or promote autonomy.
Task grants only narrow a Titan's installed tool and write scope. They expire
within 10 minutes and never carry over to retries; reauthorize the same or a
smaller scope with fresh `--grant-*` flags on `runs retry`.
The optional monitor runs outside worker execution. It samples journal/ruling
consistency and flags review-required, interrupted, timed-out, and
stalled runs without granting approval or changing rulings. It saves redacted alerts in the operator's home
directory, not the target project.
After reviewing an alert, run `runs escalations ack` with the exact run ID, the code, and a reason.
The original alert stays on disk and `runs escalations` keeps listing it, marked acknowledged; the
monitor stops exiting 1 for that alert alone. A different code on the same run still escalates.
`acknowledged` means every current alert has an acknowledgement record. It does not mean the audit
passed or that anyone approved the run. An acknowledgement is a one-time record; it never edits the
run or its ruling.

Verification checks expose `status` as `passed`, `failed`, `blocked`, or `skipped`.
`blocked` means a canonical target check could not run because required tooling was
unavailable; it is distinct from a target test failure and is never treated as a
passing fallback.

### Providers

Set the Python provider with `config set provider <name>`. It applies to the
Python Titans in the run:

| Provider | Backend | Credential |
|----------|---------|------------|
| `openai` (default) | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Messages API | `ANTHROPIC_API_KEY` |
| `humanizer` | a local llama-server at `http://127.0.0.1:8080/v1` | none |

Themis has a separate native backend:

| Backend | Backend process | Credential |
|---------|-----------------|------------|
| `openai` (default) | OpenAI-compatible HTTP | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Messages API | `ANTHROPIC_API_KEY` |
| `humanizer` | local llama-server | none |
| `codex` | Codex CLI subprocess | Codex ChatGPT OAuth |

Setting `provider=anthropic` also selects the Anthropic Themis backend. `themisBackend` can
override that choice; `themisModel` overrides the backend model.

```bash
codex login                       # once per machine
./bin/mount-othrys config set themisBackend codex
./bin/mount-othrys config set themisModel gpt-6-sol   # optional
./bin/mount-othrys ask --titan themis "review this design"
```

The Codex backend runs `codex exec` read-only with `--ephemeral`, `--ignore-user-config`,
`--ignore-rules`, and a minimal environment. It never reads `~/.codex/auth.json`, keeps OAuth
tokens inside Codex, and applies only to Themis. `OTHRYS_CODEX_BIN` points at another Codex
binary. Set `themisModel` only if Codex should receive an explicit `--model`; otherwise Codex
chooses its default. Python tool-using Titans still need OpenAI, Anthropic, or the humanizer
endpoint.

The engine passes workers the selected provider credential and an explicit allowlist of runtime
settings; other inherited variables stay out. The Python configuration loader may still read
the target workdir's `.env`, so treat that file as input to a trusted worker. The `humanizer`
provider needs no key at all, so a local model server works offline.

### Titan outcomes

A Titan that answers finishes the run. A Titan that opens a multi-step workflow
reports an intermediate state instead, because the work is not finished: Coeus
answers with an interview draft and the run points at the command that
continues it.

```bash
./bin/mount-othrys ask --titan coeus "plan this feature" --workdir <project>
# ✗ workflow: Titan returned an intermediate workflow state.
#   Continue it with: ./bin/mount-othrys coeus continue <draft path>
```

### Quality Assurance & Testing
```bash
# Fast local checks and the boundary trials
npm run selfcheck
npm run smoke
npm run trials

# Two fresh-nonce tasks through the real CLI, checked against the response,
# the run journal, the audit trail, and the repository state
npm run verify:run

# Run all tests and type checks across all packages
make check

# Or directly run the verification script
./check-all.sh
```

The current gate covers TypeScript builds, strict Python type checks (the shared
`othrys` library included), all package tests, 47 cross-language command-policy
cases, 25 canonical routing examples, Stop-Slop prompt compliance (10 core prompt
and doc files plus the prose the engine and the Python packages carry), Humanizer
provider verification,
declared policy parity against the
enforced boundary, polyglot target verification across Node, Python, Cargo, and Make
workspaces, cross-IDE domain skill discovery across .agents and .claude formats,
stale Python virtualenv launcher recovery,
and adversarial boundary trials (Seatbelt escape, tool guard rejection, audit tampering,
and resource ceilings).
Target verification is fail-closed: missing or failing verification evidence halts
execution. The verifier creates scratch space outside the target workdir and
grants that directory as an explicit sandbox write root, so target-project Git
scans do not mistake verifier temporary files for project files. Git provenance
probes disable repository hooks, so a target cannot turn `core.fsmonitor` into
host code execution before the sandbox starts.

`make check` and `./check-all.sh` run the same checks, and both now include the
two cross-language parity gates that CI runs. A boundary trial that cannot run on
the current machine fails the gate instead of reporting a pass it did not earn.

Each verification check exposes one of four statuses:

- `passed`: the check succeeded.
- `failed`: the check ran and found a target failure.
- `blocked`: required tooling was unavailable; `passed` stays false and the
  aggregate workflow fails.
- `skipped`: an intentional providerless dry-run step; `passed` stays true for
  compatibility, but the check does not validate live model reasoning.

Mount Othrys never installs target tooling or swaps in weaker commands. Configure
missing dependencies and rerun the canonical target check.
The workflow accepts legacy checks without a status and normalizes them to `passed` or
`failed` at its boundary. Audit persistence failures emit an `audit:error`
diagnostic without replacing the workflow result. Default Python compilation
covers every eligible `.py` file rather than a fixed sample, and declared pytest
and Ruff checks run when the target configures them.

Remaining risks are:

- Target verification can be **blocked** when a canonical external tool is absent
  (for example, Beads' Bazel-backed `make check` without `bazel` or `bazelisk`).
  Mount Othrys reports the block and remediation hint but does not install the
  dependency or downgrade to a weaker target command. Configure the target
   environment before rerunning the canonical check.
- A nested Titan command re-executes only after the outer `sandbox_runner`
  marks it as already isolated. This avoids nested Seatbelt/bubblewrap launch
  failures, but does not make the outer sandbox an OS-level defense against a
  compromised worker.
- Worker processes need network access for provider requests, and the sandbox does not
  restrict that access to the provider endpoint. A compromised worker could make other
  network requests. `OTHRYS_WORKER_NETWORK=deny` removes egress, and a provider call
  that needs it then fails.
- The Seatbelt/bubblewrap sandbox reads through an allowlist: the OS runtime, the
  installed toolchains, the worker's Python environment, the workdir, and the
  declared write roots. Everything else stays unreadable, including the rest of
  the home directory. The sandbox still masks credential stores that fall inside
  a readable root, such as a home directory under a temporary path.
- End-to-end provider-backed runs depend on configured provider credentials or a
  local `llama-server`; `--dry-run` skips live model reasoning and
  cannot detect provider, prompt, or Titan-response regressions.
- Default target verification runs caller-supplied project build, test, and lint commands
  inside a sandbox, but compiler and build-script behavior in complex polyglot
  workspaces remains an integration boundary. `--verify-host` is an explicit escape
  hatch for trusted workdirs: it runs those checks outside Seatbelt and inherits host
  filesystem, network, credentials, and process privileges.
- Python virtualenvs contain absolute interpreter paths. `setup.sh` now detects
  stale launchers after a checkout move and recreates the affected `.venv`, but
  external virtualenv corruption may still require manual cleanup.
- `npm run smoke` always checks local routing. Without a provider credential or local
  Humanizer server, the command skips the live provider check. This pass does not
  prove live model execution.
- Target runs write durable evidence to `<workdir>/.sisyphus/`. Treat these run
  journals and audit records as expected harness files when reviewing target changes.
- Python Titan `tool:start` events include the full tool argument object, which can contain
  target project data; `tool:complete` carries up to 300 output characters. EventBus consumers
  should treat these payloads as sensitive and avoid persisting or displaying them by default.
- Verification records capture the canonical workdir, Git HEAD when available, capture time,
  worktree state, hashes for recognized lockfiles, tool versions, and requested/effective
  verification commands. The lockfile scan covers the target root and workspace directories up to
  three levels deep, skips vendored and build trees, and stores hashes rather than contents. It
  omits changed paths, file contents, and lockfiles below that depth. Tool versions cover the
  commands the verification ran and the tools the target's build files name; they do not cover
  every nested dependency. Version probes run outside the OS sandbox, because each sandboxed
  command adds seconds to a verification. Treat the records as local evidence rather than
  reproducible proof.
- The local hash-chained audit trail detects ordinary edits but cannot detect a truncated tail on
  its own. A checkpoint copy outside the target workdir detects truncation and a wholesale rewrite
  of the trail with a recomputed chain, but the checkpoint lives in the same user's account, so it
  is not independent of that account. Keep checkpoints enabled and protected; `audit-verify`
  refuses to certify a non-empty trail without one, and it does not certify entries the
  checkpoint has not copied.
- The engine's default Atlas path runs `atlas design`, which creates a design boulder and returns
  an intermediate result. It does not execute the tasks. Atlas task subagents read files and list
  directories; they do not provide a delegation or write tool. Use Talos or Iapetus for
  implementation.
- Kronos carries the target workdir write scope so its delegated Titans can write through the
  outer sandbox. This broadens the parent scope; use Kronos only with trusted targets. A
  tool-policy refusal in a Talos child now exits non-zero, while other tool errors remain
  model-reported.
- Target-provided skills stay opt-in: the engine ignores workdir `.agents`/`.claude` skills unless
  `OTHRYS_TRUST_WORKDIR_SKILLS=1`. Enable that only for trusted targets; the installation's own
  `.agents/skills/` remains the fallback.
- The security-posture gate no longer runs in `make check`, `check-all.sh`, or CI. It produced
  findings only on a machine with an installed, importable Jarvis-05; everywhere else it printed
  `NOT RUN` and exited zero, so it asserted nothing for most contributors. **Severity: medium**,
  because the local gate no longer runs a secret scan. Jarvis-05 has no published distribution
  and CI cannot install it, so the fix needs a different scanner. Follow-up: wire a distributable
  scanner (for example `gitleaks` or `trufflehog`) into CI, or restore the gate as an optional
  target that fails when Jarvis-05 is absent.
- Routing intent is still regex-based, so a trigger can match a phrase that carries no such intent.
  The `deep ` pattern was one instance, and the golden corpus now covers it. **Severity: low**,
  because the router falls through to the default Titan, which reports its classification and
  accepts a `--titan` override. Follow-up: add a golden example for every trigger that can appear
  in ordinary prose.
- The command guard filters intent, and the OS sandbox enforces capability. They are different
  jobs, and an allowlisted executable is not by itself a confined command. `rg` carried two
  options that name a program to run (`--pre`, `--hostname-bin`), `uv run` reached any program it
  named, and `git branch` mutated the repository while counting as read-only. Those three now
  face explicit rules, and `scripts/command-policy-cases.json`, the declaration gate, and the
  boundary trials cover them. **Severity: medium**, because the class stays open: each tool added
  to `allowed_executables` needs a check for options that exec, and the guard cannot know about
  one it was not told. Follow-up: review every addition to `allowed_executables` for
  program-naming options, and prefer adding a rule to `refused_option_names` over trusting the
  tool. `--verify-host` and target-supplied build scripts still run target-controlled code by
  design; that path is an explicit opt-in for trusted workdirs.
- `runs clean` reads every record to filter on status, so its listing cost still grows with the
  journal even though removal now runs through a bounded pool. **Severity: low**, because removal
  dropped from 606ms to 96ms at 2,000 records and the listing is inherent to a status filter.
  Follow-up: an index keyed by status, if journals grow past the tens of thousands.
- `scripts/bench-run-journal.mjs` covers the journal only. The engine's other hot paths are
  provider-bound, so measuring them needs a credential this environment does not hold.
  **Severity: low**, because network time dominates those paths rather than local work.
  Follow-up: run the benchmark against a configured provider before any claim of end-to-end
  performance.
- The native Themis adapter uses `themisBackend`, which follows `provider` unless overridden.
  Codex runs read-only, applies only to Themis, and inherits the trusted-workdir assumption
  because project instructions can influence Codex. The Anthropic backend uses
  `ANTHROPIC_API_KEY` and maps a GPT/Codex default model id to `claude-opus-4-5`.
- Python target verification runs pytest and Ruff when the target's pyproject configures them. A
  target Python environment without those tools reports `blocked`; the verifier does not install
  them.
- The Stop-Slop gate reads extracted engine and package prose rather than every
  source file. Package READMEs and `.toml` metadata remain outside the gate. The
  repository pins its rulebook under `vendor/stop-slop`, so upstream refreshes
  require an explicit vendor update.
- macOS may create AppleDouble `._*` resource-fork sidecars on mounted volumes.
  Test and prose discovery excludes these metadata files; the checks do not
  remove them from the filesystem, so review and clean them when needed.
- TypeScript packages (`engine`, `themis`, `heracles`) keep `package-lock.json` files. Python
  packages use `pyproject.toml` version ranges and per-checkout virtual environments; Python
  dependencies are not locked. `setup.sh` remains the canonical bootstrap entrypoint after cloning
  or moving the checkout.
SIGINT and SIGTERM trigger worker cancellation. Retries remain bounded and opt-in, targeting
transient timeouts and output failures. Declared writable roots constrain Python worker write
tools, while native provider requests honor the persisted engine token budget. Worker subprocesses
run with kernel resource limits. `OTHRYS_MAX_FILE_BYTES` caps the size of a file a worker may
write (`RLIMIT_FSIZE`), `OTHRYS_MAX_CPU_SEC` caps its CPU time (`RLIMIT_CPU`),
`OTHRYS_MAX_PROCESSES` caps how many processes it may fork (`RLIMIT_NPROC`), and
`OTHRYS_MAX_ADDRESS_SPACE_BYTES` caps its address space (`RLIMIT_AS`, honoured where the kernel
accepts it). Local run journals live under
`<workdir>/.sisyphus/runs/`, and every execution appends to a hash-chained audit log at
`<workdir>/.sisyphus/audit.jsonl` with request correlation IDs, verified by `mount-othrys audit-verify`.
`mount-othrys audit list --workdir <project>` prints those IDs; filter by exact `--correlation` or
`--run` (the audit subject). Listing refuses a broken local hash chain; use `audit-verify` to check
checkpoint and remote anchor coverage as well.
Each entry is also copied to a checkpoint under `~/.mount-othrys/audit-checkpoints/`, outside the
target workdir, so a rewrite of the target's trail cannot hide from the comparison.
`mount-othrys audit-verify` reports that comparison and exits non-zero when the trail and the
checkpoint disagree. Set `OTHRYS_AUDIT_CHECKPOINT_DIR` to keep the checkpoints elsewhere, or
`OTHRYS_AUDIT_CHECKPOINT=off` to turn them off.
For a remote anchor, set `OTHRYS_AUDIT_S3_BUCKET` and `OTHRYS_AUDIT_S3_RETENTION_DAYS`; the AWS SDK
uses its normal credential chain. `OTHRYS_AUDIT_S3_REGION` overrides the SDK region, and
`OTHRYS_AUDIT_S3_PREFIX` changes the object prefix. Each entry uses a conditional S3 write with
Object Lock compliance retention, and `audit-verify` checks remote coverage and content. The bucket
must have Object Lock enabled and versioning active. Restrict the writer to `PutObject`, `GetObject`,
and `ListBucket`, plus `PutObjectRetention` for the retention headers; deny deletion and delete-marker creation, since Object Lock protects object
versions but does not stop a privileged writer from hiding one behind a delete marker. Choose a
retention period that meets your policy. An unavailable or incomplete configured S3 anchor makes
`audit-verify` fail; failed S3 writes emit `audit:error`, but do not abort the workflow.

[`docs/REMEDIATION-REPORT.md`](docs/REMEDIATION-REPORT.md) documents repository remediations with
evidence and residual risks. The report covers engine context propagation, a single canonical
routing table, and follow-on findings with per-finding impact, root cause, and verification.
[`docs/REMEDIATION-2026-12-15.md`](docs/REMEDIATION-2026-12-15.md) records the sandbox read-boundary
and public audit-list wrapper remediation, its acceptance criteria, validation commands, and residual risks.
[`docs/REMEDIATION-2026-11-17.md`](docs/REMEDIATION-2026-11-17.md) records the runtime
remediation of the Titan dispatch and provider paths. Supporting detail lives in
[`docs/REMEDIATION.md`](docs/REMEDIATION.md), [`docs/CI-GUARDRAIL.md`](docs/CI-GUARDRAIL.md),
and the [`docs/validation/`](docs/validation/) evidence archive.

### 2026-12-03 verifier hardening

Full Mount Othrys gate: **PASS** (13/13 steps, exit 0).

- TypeScript tests: **PASS** (220 engine, 15 Themis, 10 Heracles).
- Python tests: **PASS** (203).
- Verifier provenance: **PASS**. Git probes disable repository hooks; a malicious `core.fsmonitor` fixture leaves no marker.
- Python target verification: **PASS**. Declared pytest checks run, and Ruff discovery uses the executable. Failing fixtures exit non-zero; passing fixtures exit zero.
- Empty writable scope: **PASS**. `OTHRYS_WRITABLE_PATHS=""` refuses the write tool instead of falling back to the workdir.
- Atlas design path: **PASS**. The engine receives an intermediate status and a continuation path; no completed claim.
- Kronos nested execution: **PASS** (scripted provider). A delegated write creates the target file, and a policy refusal exits non-zero.
- Talos ambiguity: **PASS** (scripted provider). `--json` returns an intermediate question, and the engine exits non-zero.
- Audit truncation: **PASS**. `audit-verify` exits non-zero for a non-empty trail without a checkpoint and for a trail with entries beyond the checkpoint.
- Target-skill trust: **PASS**. The engine ignores a workdir skill by default and loads it only with `OTHRYS_TRUST_WORKDIR_SKILLS=1`.
- Codex OAuth Themis backend: **PASS** (fake Codex CLI and live ChatGPT OAuth). The tests cover read-only arguments, stdin prompt, minimal environment, timeout, cancellation, and login failures. A live Themis run returned the requested marker through `themisBackend=codex`.
- Anthropic Themis backend: **PASS** (fake Messages API). The tests cover request shape, headers, system handling, usage, errors, and model mapping. No Anthropic credential was available for a live call.
- Stop-Slop and boundary trials: **PASS** (0 violations; 5 probes, 18 checks).
- Security posture: **NOT RUN** (Jarvis-05 absent).

The Atlas read-only subagent limitation remains; see Remaining risks above. The counts in the 2026-11-17 section record that earlier run.

### 2026-11-17 validation

Full Mount Othrys gate: **PASS** (13/13 steps, exit 0).

- TypeScript builds and strict type checks: **PASS** (engine, themis, heracles).
- TypeScript tests: **PASS** (191 engine, 15 Themis, 10 Heracles).
- Python type checks: **PASS** (58 files aggregate; 6 packages strict, `othrys` included).
- Python tests: **PASS** (175).
- Python virtualenv launcher recovery: **PASS** (stale `pip` launcher recreated).
- Cross-language command-policy parity: **PASS** (26 cases).
- Cross-language routing parity: **PASS** (7 entries, 23 golden examples).
- Declared policy against the enforced boundary: **PASS** (169 lines).
- Security posture (Jarvis-05): **PASS** (no HIGH secret findings).
- Stop-Slop prompt and prose gate: **PASS** (10 target files plus the engine's and the
  packages' prose, 0 violations). Runs in CI as well, against the pinned linter.
- Boundary trials: **PASS** (5 probes, 18 checks, 0 skipped).
- Atlas target verification against a local BenchCAD checkout: **PASS** (source
  compilation, offline pytest, and Ruff; no source files changed).
- Coeus target verification against a local BenchCAD checkout: **PASS** (source
  compilation, offline pytest, and Ruff; Coeus remained in its documented inquiry
  intermediate state).

Runtime, against a live provider and a live sandbox:

- All seven Titans answered a request; six finished the run and Coeus
  returned an intermediate interview draft with its continuation command.
- Target verification ran the real build, test and lint of an npm target, a
  Python target, a Make target and a Cargo target inside the sandbox.
- A failing target exited 1 with the failing check named.
- The sandbox refused a worker that tried to write outside its root, to write to
  `/etc`, to run `rm -rf /`, to run an unapproved executable and to chain shell
  commands.
- SIGINT cancelled a running worker and left a cancelled run journal.
- The audit trail verified after 17 chained entries.

### 2026-11-07 validation

- Targeted verifier regression: **PASS** (13/13 engine tests).
- Sandbox tests: **PASS** (16/16 Python tests).
- Full Mount Othrys gate: **PASS** (123 engine, 15 Themis, 10 Heracles,
  149 Python, and 18 boundary checks).
- Target exo-f5-max build and lint through the verifier: **PASS**.
- Full exo-f5-max tests through Seatbelt exceeded the 180-second target timeout;
  a direct target run passed with 808 passed, 0 failed, and 6 skipped.

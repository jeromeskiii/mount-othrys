# Driving a project with Mount Othrys

A setup guide for running the Mount Othrys engine against a target project. The engine
classifies each request, routes it to a Titan, runs Python workers inside an OS sandbox, and
records the run as evidence.

**The engine never performs inference.** It routes, sandboxes, journals, audits, and
verifies. The Titan workers call the model provider themselves, and the provider owns the
reasoning. This is the same split the Agent Cockpit uses in
`agent-cockpit/src/backends/codex.ts`: spawn the worker, translate its output into one
normalised vocabulary, and never reimplement the worker's behaviour.

**A credential usually is involved.** The `humanizer` provider talks to a local
`llama-server` and needs no key, but the `openai` and `anthropic` providers need
`OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. The engine passes the selected credential to the
worker and keeps every other inherited variable out of the worker's environment.

Adapted from `CodexRunner-Setup.md`, which drives a repository with the OpenAI Codex CLI.

---

## 1. What you need

| Requirement | Version | Check |
|---|---|---|
| macOS or Linux | macOS 13+ | `sw_vers` |
| Node.js | 22+ | `node --version` |
| Python | 3.11+ | `python3 --version` |
| OS sandbox | Seatbelt (macOS) or `bwrap` (Linux) | `command -v sandbox-exec` / `command -v bwrap` |
| Provider credential | see section 2 | `./bin/mount-othrys config show` |

The engine runs the sandbox through `python3 -m othrys.sandbox_runner`. Point it at a
different interpreter with `OTHRYS_PYTHON` if `python3` on your `PATH` is not the one that
holds the `othrys` package.

Sandbox availability is a hard requirement at runtime, not a nicety. When neither Seatbelt
nor bubblewrap is present the worker refuses to start, so a missing sandbox fails the run
instead of silently running unsandboxed.

Verified on: macOS 27.2.1 (arm64), Node v24.19.0, npm 11.17.0, Python 3.14.4, 14 CPUs,
Seatbelt via `/usr/bin/sandbox-exec`.

---

## 2. Install Mount Othrys and configure a provider

```sh
cd /path/to/mount-othrys
npm install
npm run setup
```

`npm run setup` runs `setup.sh`, which installs the shared `othrys` Python library, installs
the TypeScript dependencies for `engine`, `themis`, and `heracles`, builds `engine/`, and
creates a `.venv` in each Python Titan (`atlas`, `coeus`, `iapetus`, `talos`, `kronos`).
The direct equivalent is `bash setup.sh`.

Two details in that script matter when it fails:

- The Titan packages install from this checkout with `--no-deps`, so pip never reaches PyPI
  for a package named `atlas`.
- An editable install records an absolute path. If you move or rename the checkout, the
  workers stop importing their siblings. `setup.sh` detects that and recreates the affected
  `.venv`; `scripts/test-setup-venv.sh` guards the behaviour.

### Configure the provider

```sh
export OPENAI_API_KEY=sk-...
./bin/mount-othrys config set provider openai
./bin/mount-othrys config set defaultModel gpt-4o-mini
```

| Provider | Backend | Credential |
|---|---|---|
| `openai` (default) | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Messages API | `ANTHROPIC_API_KEY` |
| `martllm` | `https://api.martllm.com/v1` (OpenAI-compatible) | `MARTLLM_API_KEY` |
| `humanizer` | a local `llama-server` at `http://127.0.0.1:8080/v1` | none |

Themis follows the selected provider by default, including `provider=anthropic`. Override it
with `themisBackend=openai`, `anthropic`, `martllm`, `humanizer`, or `codex`. Codex OAuth is available only
for Themis and only when the Codex CLI is installed and logged in:

```sh
codex login
./bin/mount-othrys config set themisBackend codex
./bin/mount-othrys config set themisModel gpt-6-sol   # optional
./bin/mount-othrys ask --titan themis "review this design"
```

The Codex backend runs `codex exec` read-only with `--ephemeral`, `--ignore-user-config`,
`--ignore-rules`, and a minimal environment. It does not read `~/.codex/auth.json` and does
not apply to Python tool-using Titans. Set `OTHRYS_CODEX_BIN` to use another Codex binary;
`themisModel` adds an explicit `--model`.

The `humanizer` provider needs no key, so a local model server works offline:

```sh
./bin/mount-othrys config set provider humanizer
export OTHRYS_HUMANIZER_URL=http://127.0.0.1:8080
export OTHRYS_HUMANIZER_MODEL=<model-name>
```

To try MartLLM without changing saved settings, select a current chat model
from `https://api.martllm.com/v1/models` and run:

```sh
export MARTLLM_API_KEY=<your-key>
OTHRYS_PROVIDER=martllm OTHRYS_MARTLLM_MODEL=<vendor/model> \
  ./bin/mount-othrys ask --titan talos --workdir /path/to/project "answer this"
```

Or persist `provider=martllm` and `defaultModel=<vendor/model>` with `config set`.
MartLLM requires an explicit namespaced model; the OpenAI default is not
silently sent to MartLLM. Themis follows `martllm` unless you explicitly
configured another `themisBackend`. The key is read from the environment (or
the engine's `apiKeys.martllm` setting), never printed. These requests incur
MartLLM charges and send the task content to the model provider.

Settings persist to `<root>/.othrys/config.json`. The engine creates that file with owner-only
permissions and its directory with owner-only traversal, because it can hold API keys.

```sh
./bin/mount-othrys config show      # effective settings, secrets redacted
./bin/mount-othrys config path      # where the settings live
```

`config set` accepts `provider`, `themisBackend`, `themisModel`, `defaultModel`,
`thinkingBudget`, `maxTokens`, and `timeout`. The defaults are `openai` for the provider and
Themis backend, no explicit Themis model, `gpt-4o-mini`, `32000`, `16000`, and `600` seconds.

---

## 3. Point it at a target project

The target is a directory. The engine reads it, writes run evidence beside it, and runs
verification commands inside it.

```sh
./bin/mount-othrys ask --workdir /path/to/project "fix the auth bug"
```

A target can carry skills, but the engine ignores workdir skills by default because their
instructions reach the worker's system prompt. Set `OTHRYS_TRUST_WORKDIR_SKILLS=1` only for a
trusted target. With that opt-in, discovery looks in this order and stops at the first directory
that holds a skill:

1. `<workdir>/.agents/skills/`
2. `<workdir>/.claude/skills/`
3. `<mount-othrys-root>/.agents/skills/`

The installation's own `.agents/skills/` remains the trusted fallback when the target
contributes nothing.

Each skill is a directory containing a `SKILL.md`:

```markdown
---
name: performance-review
description: Review a change for performance regressions
triggers: performance, slow, latency
allowed-tools: read, list_dir
version: 1.0.0
---

Instructions appended to the Titan's system prompt when a trigger matches.
```

`triggers` is a comma-separated list of keywords matched against the request. A skill with no
triggers never activates. `allowed-tools` is advisory: the engine renders it into the prompt,
and the tool boundary comes from the Titan registry instead.

---

## 4. Build it

```sh
npm run build
```

This builds `engine/`, `themis/`, and `heracles/`, then asserts that `engine/dist/cli.js`
exists and that `heracles/dist/index.js` imports cleanly under Node ESM. The CLI lives at
`engine/dist/cli.js`; `bin/mount-othrys` is a shell wrapper around it.

Define a shell alias to save typing:

```sh
alias othrys='/path/to/mount-othrys/bin/mount-othrys'
```

Check the installation:

```sh
./bin/mount-othrys status
```

```
=== Mount Othrys — Titan Status ===

✓ atlas
✓ coeus
✓ iapetus
✓ talos
✓ heracles
✓ themis
✓ kronos

=== Engine ===
✓ TypeScript engine built

=== Python Services ===
✓ atlas venv exists
✓ coeus venv exists
✓ iapetus venv exists
✓ talos venv exists
✓ kronos venv exists
```

`./bin/mount-othrys titan --list` prints every Titan with its domain, adapter type, and
model.

---

## 5. Run it

### 5.1 See what it would do (no cost, no provider call)

```sh
./bin/mount-othrys ask --dry-run --workdir /path/to/project "Summarise the build system"
```

Add `--json` for the machine-readable form:

```json
{
  "mode": "talos",
  "phase": "execute",
  "output": "dry-run: skipped talos execution",
  "metadata": {
    "dryRun": true,
    "reason": "Default to talos (primary executor)",
    "correlationId": "corr_run_9033841a-5753-4d2c-9ef7-cbc77b060549",
    "runId": "run_9033841a-5753-4d2c-9ef7-cbc77b060549"
  },
  "verification": {
    "passed": true,
    "checks": [
      {
        "name": "dry-run",
        "passed": true,
        "status": "skipped",
        "detail": "Titan execution skipped by explicit request"
      }
    ]
  },
  "status": "completed"
}
```

A dry run still classifies the request, still opens a run journal, and still writes an audit
entry. It skips the Titan and the provider call, so it proves routing and not reasoning.

To classify without touching the workdir at all:

```sh
./bin/mount-othrys route --json "plan this feature"
```

### 5.2 A real task

```sh
./bin/mount-othrys ask --workdir /path/to/project \
    "Find the version constant declared in the config module and report it."
```

Force a specific Titan with `--titan`, which bypasses the router:

```sh
./bin/mount-othrys ask --titan themis --workdir /path/to/project \
    "Review this design for boundary problems"
```

Opt into target verification. `--verify` runs the target's own build, test, and lint
scripts inside the sandbox after the Titan finishes:

```sh
./bin/mount-othrys ask --verify --workdir /path/to/project "fix the auth bug"
```

Add your own checks with `--verify-command`, which is repeatable. Custom checks
run in addition to the target's discovered build, test, and lint checks:

```sh
./bin/mount-othrys ask --verify-command "cargo test -p jj-lib" --workdir /path/to/project \
    "fix the auth bug"
```

A run that fails exits non-zero and names the failing check on stderr.

### 5.2.1 Watch a run while it works

The engine emits lifecycle events while a run executes, and the CLI renders
them to **stderr**. Stdout carries only the result, so a pipeline that parses
it sees the same document it saw before progress existed.

```
  → talos (Trigger match: /fix the/ → talos)
  · executing
    ⚙ bash: pytest tests -q
    ✗ bash failed
    ✗ verification failed (1 of 2)
      - test: 3 failed, 12 passed
```

A failed tool prints a line. A failed verification names each check that did
not pass. The renderer never changes control flow: a run whose stderr is
closed, as in `2>/dev/null`, still completes and still exits with its own
status.

`--json` turns the renderer off, so stderr stays empty and stdout stays one
parseable document.

### 5.2.2 Read the run journal

`runs list` and `runs show` read the records under `<workdir>/.sisyphus/runs`.
A file in that directory that is not a run record does not stop the listing:
macOS writes an AppleDouble `._name` sibling on volumes without native
extended attributes, and one damaged record is skipped rather than hiding the
records beside it. `runs show <id>` stays strict, so a corrupt record reports
as an error instead of appearing to be a run that never happened.

```sh
./bin/mount-othrys runs list --workdir /path/to/project
./bin/mount-othrys runs show <run-id> --workdir /path/to/project
```

`runs show` reads one record by id and does not scan the directory, so its
cost does not grow with the number of runs kept. `runs clean` still reads every
record, because it filters on status, but it removes the matches with a bounded
pool rather than one file at a time. `scripts/bench-run-journal.mjs` measures
both paths against a seeded journal:

```sh
node scripts/bench-run-journal.mjs --records 2000 --repeats 20
node scripts/bench-run-journal.mjs --records 2000 --repeats 20 --json
```

### 5.3 Keep the artefacts

Every run leaves two kinds of evidence in the target workdir:

```
<workdir>/.sisyphus/
├── audit.jsonl            # hash-chained audit trail
└── runs/
    └── run_<uuid>.json     # one journal record per run
```

Read them back with the CLI:

```sh
./bin/mount-othrys runs list --workdir /path/to/project
./bin/mount-othrys runs show <run-id> --workdir /path/to/project
./bin/mount-othrys audit list --workdir /path/to/project
./bin/mount-othrys audit list --workdir /path/to/project --run <run-id> --json
./bin/mount-othrys audit-verify --workdir /path/to/project
```

An audit entry carries the subject, action, operator, correlation ID, timestamp, and the
hash chain:

```json
{
  "subject": "run_9033841a-5753-4d2c-9ef7-cbc77b060549",
  "action": "run.completed",
  "operator": "cli",
  "correlationId": "corr_run_9033841a-5753-4d2c-9ef7-cbc77b060549",
  "at": "2026-11-18T19:44:26.748Z",
  "previousHash": "4ba803582d4fb96067b26b55b1bf2a926567c57d03bedab245b7c279b1172874",
  "hash": "fa82ce20de920f111fae5fd84169c6cf0a28f32163d43dd5a32a854944a1b077"
}
```

Each entry is also copied to `~/.mount-othrys/audit-checkpoints/`, outside the target
workdir, so a rewrite of the target's trail cannot hide from the comparison. `audit-verify`
refuses a non-empty trail without a checkpoint and fails when the checkpoint holds fewer
entries than the trail. Set `OTHRYS_AUDIT_CHECKPOINT_DIR` to keep the checkpoints elsewhere,
or `OTHRYS_AUDIT_CHECKPOINT=off` to turn them off.

For a remote anchor, set `OTHRYS_AUDIT_S3_BUCKET` and `OTHRYS_AUDIT_S3_RETENTION_DAYS`.
`OTHRYS_AUDIT_S3_REGION` and `OTHRYS_AUDIT_S3_PREFIX` override the region and the object
prefix. The bucket needs Object Lock enabled and versioning active. `audit-verify` checks
remote coverage and content, and an unavailable or incomplete anchor makes the command fail.

### 5.4 Continue the same conversation

`run.finished`-style continuation is a journal replay. `runs retry` re-runs a failed,
interrupted, or review-required run through the same Titan with the same prompt:

```sh
./bin/mount-othrys runs list --workdir /path/to/project
./bin/mount-othrys runs ruling <run-id> --workdir /path/to/project --json
./bin/mount-othrys runs audit-sample --workdir /path/to/project --rate 1 --json
./bin/mount-othrys runs retry <run-id> --workdir /path/to/project --retries 1
```

`runs retry` rejects `completed` and `intermediate` runs. A retry creates a new run ID;
it never changes the original record. Each terminal journal record has a separate ruling
at `<workdir>/.sisyphus/rulings/<run-id>.json`. The ruling records the engine's
deterministic verdict, check statuses, and hashes of the output and check details. It
does not store the prompt, answer text, tool arguments, or stderr. It is not an
independent model assessment or a proof that the answer is correct. `runs clean` removes
selected journal records but leaves rulings as decision evidence.

`needs_review` means a worker returned structured response text after a tool-policy
refusal. It is **not a pass**: the CLI exits nonzero and `verification.passed` is false.
A missing or malformed response remains `failed`; a target check failure remains
`failed`. No automatic review approval is performed. If a required ruling cannot be
written, the run fails rather than returning success without a decision record.

`runs audit-sample` selects run IDs by hashing each ID with a random seed. The report
returns that seed; pass `--seed` to reproduce the same sample. `--rate 1` inspects
every run. It compares IDs, correlation IDs, verdicts, check hashes, and the saved
output hash without printing the prompt or response. A missing ruling on a new run,
an unreadable record, or a mismatch fails the command. Older records without a
required-ruling marker produce a warning when their ruling is absent. This is a
read-only operator check, not an automatic monitor or a model quality review.
If the sample selects no runs, the report says `not_run` and the command exits 2;
zero evidence never counts as a pass. Both files live in the same account, so an
attacker who can rewrite the journal and ruling can forge consistency between them.
Continue to use `audit-verify` to check the separate hash-chained trail and checkpoint.

A planner stops short on purpose. Coeus answers with an interview draft, and the engine
reports that as an intermediate state rather than a success:

```sh
./bin/mount-othrys ask --titan coeus --workdir /path/to/project "plan this feature"
# ✗ workflow: Titan returned an intermediate workflow state.
#   Continue it with: ./bin/mount-othrys coeus continue <draft path>
```

### 5.5 Survey and autonomy phases

```sh
./bin/mount-othrys tahrir --workdir /path/to/project --json
./bin/mount-othrys ask --autonomy shadow --workdir /path/to/project "inspect the task"
./bin/mount-othrys ask --autonomy supervised --verify --workdir /path/to/project "fix the bug"
./bin/mount-othrys autonomy status --json
./bin/mount-othrys autonomy promotion-check --titan talos --to autonomous --workdir /path/to/project --json
```

`tahrir` reads the target's build metadata and reports the same checks the
verifier would discover, executable availability, lockfile names, whether
`.env` exists, and the number of ruling files. It never runs a build, invokes
a provider, reads `.env` contents, or prints script bodies. A target with no
checks exits 2; missing required tools exit 1. The report stays in stdout
unless the operator saves it.

`--autonomy shadow` records the route and an intermediate ruling without
starting the Titan or target checks. It exits nonzero and rejects `--verify`
or `--verify-command` rather than silently ignoring requested checks.
`--autonomy supervised` requires `--verify` or a `--verify-command`, runs the
Titan, then requires the real target check to pass. A missing check fails; a
dry-run cannot satisfy supervision. `runs retry` preserves a recorded phase:
for a supervised retry, pass the verification options again. Without
`--autonomy`, the existing autonomous behavior remains unchanged. These
phases are explicit per-run controls, not automatic promotion or per-Titan
policy changes. The installation now sets a ceiling for each Titan in
`.suit/policy.yaml`, checked against the engine's effective map by the
declaration gate. Target workdir policy files and per-run options cannot
raise a ceiling. All ceilings initially remain `autonomous` to preserve
existing behavior. A request above a ceiling fails before worker spawn,
records an `autonomy_denied` ruling, and exits nonzero; it is never silently
downgraded. The same runner enforces this for `ask`, `route --execute`, and
`runs retry`.

`autonomy promotion-check` gathers a read-only target survey, a full ruling
consistency audit, three clean runs in the current phase, and hash-chain and
checkpoint checks. It refuses a direct jump from `shadow` to `autonomous`.
It returns `readyForReview`, not approval: only a reviewed installation
code/policy change raises a ceiling. The declaration gate requires a reason
for every ceiling and, when the committed policy already has ceilings, a new
reason and matching report at `docs/validation/autonomy/<titan>.json` for any
raise. These local files live under one account; a human must review the
evidence, because a compromised account can forge it.

### 5.6 Temporary task grants

```sh
./bin/mount-othrys ask --titan talos --workdir /path/to/project \
  --grant-tool read --grant-tool edit --grant-write-path src \
  --grant-reason "update the source module" --grant-ttl-seconds 300 "make the change"
```

A grant narrows the Python worker's tool list and OS-sandbox write roots for
that run only. Each granted path must be an existing directory under the
target workdir and within the Titan's installed scope; symlinks escaping the
workdir, unrecognized tools, missing reasons, and lifetimes over 600 seconds
are refused before worker execution. With no `--grant-write-path`, tools have
no target write root. The sandbox still permits `.sisyphus/` for internal
worker state, but Python tools receive only the granted write paths.
`bash` remains subject to the command guard and its own nested sandbox.

The journal records the effective tool names, relative write roots, reason,
and expiry; the audit trail records grant use. Do not put secrets in the
reason. The expiry limits worker execution, including retries within the
same run. `route --execute` accepts the same flags; `route` without
`--execute` refuses a grant. `runs retry` **never** reuses the old grant:
provide a fresh reason, tool list, and optional paths. A retry cannot
widen the original scope. Without grant flags, existing Titan defaults
remain unchanged.

### 5.7 Out-of-band monitor and escalation inbox

```sh
# Run once, or keep a separate operator terminal watching:
./bin/mount-othrys runs monitor --workdir /path/to/project --rate 0.1 --json
./bin/mount-othrys runs monitor --watch --interval-seconds 30 --workdir /path/to/project
./bin/mount-othrys runs escalations --workdir /path/to/project --json
```

The monitor never runs in the worker's critical path. A watch process samples
completed journal/ruling pairs on each pass using a fresh seed, unless you
supply `--seed` to reproduce a specific sample. A pass with no eligible
sample reports `not_run` (exit 2 for a one-shot pass), not success. Evidence
errors, review-required runs, policy refusals, interruptions, timeouts, and
long-running tasks produce redacted alerts and
exit 1 for a one-shot pass. The direct review path does not depend on the
random sample. A running task must exceed 900 seconds since its last journal
update to count as stalled; adjust with `--stale-after-seconds`. The monitor
does not interrupt it. Repeated passes do not duplicate alerts.

The inbox lives under `~/.mount-othrys/escalations/<workdir-key>/`, outside the
target workdir. If the target contains that inbox (for example, the workdir is
your home directory), the monitor refuses to run. Alerts contain only the
run ID, a code, source, and timestamp:
no prompt, response, stderr, or tool arguments. Inspect a named run and its
ruling separately before acting. The monitor never changes run status,
overrides a refusal, approves a promotion, or invokes an LLM judge. It does
not start automatically; run `--watch` in a separate process or schedule
one-shot checks in your own job runner. As with local audit checkpoints, an
attacker controlling the operator account could forge this local inbox.

---

## 6. Options

| Command / option | Meaning |
|---|---|
| `route <message>` | classify a request and print the Titan; `--json` for machine output |
| `ask <message>` | route and execute a request |
| `tahrir --workdir <dir>` | read-only census of planned checks and tool availability |
| `--autonomy <phase>` | shadow, supervised, or autonomous (default); `ask` and `route --execute` |
| `autonomy status\|promotion-check` | inspect enforced ceilings or assess promotion evidence without changing policy |
| `runs monitor [--watch]` | sample evidence and create redacted alerts outside the target |
| `runs escalations` | list the operator's redacted escalation inbox |
| `--titan <name>` | force a specific Titan instead of routing |
| `--workdir <dir>` | the target project directory (default: the current directory) |
| `--verify` | run the target's build, test, and lint scripts after execution |
| `--verify-command <cmd>` | run a custom verification command (repeatable) |
| `--verify-host` | run discovered and custom target checks outside the sandbox; pass `--verify` or `--verify-command`; trusted workdirs only |
| `--dry-run` | skip Titan execution and run only the requested verification |
| `--retries <0-3>` | retry transient worker failures |
| `--worker-budget-seconds <seconds>` | cap aggregate worker and retry time (default 600 seconds); target verification has its own limits |
| `--json` | emit the result as JSON |
| `runs list\|show\|ruling\|audit-sample\|retry\|clean` | inspect runs and sample separate rulings |
| `audit list` | list local hash-chained audit events; filter by `--run` or `--correlation` |
| `audit-verify` | verify the hash-chained audit trail, checkpoint, and remote anchor coverage |
| `config show\|set\|path` | read and write engine settings |
| `status` | report which Titans and venvs are present |
| `titan [name]` | describe one Titan, or list them all |

Two options have no equivalent in the Codex runner, and the difference is deliberate:

- There is no `--model` flag on `ask`. The model comes from `config set defaultModel` or the
  per-Titan default, so a model change is a settings change rather than a per-run flag.
- There is no `--sandbox` flag. The Python worker sandbox is always on. `--verify-host` is the only
  way to run a check outside it, and it applies to target verification only, never to a Titan
  worker.

### Environment variables

The engine reads its own settings from the config file, not from the environment. These
variables change how a run behaves:

| Variable | Effect |
|---|---|
| `OPENAI_API_KEY` | credential for the `openai` provider |
| `ANTHROPIC_API_KEY` | credential for the `anthropic` provider and Themis backend |
| `ANTHROPIC_BASE_URL` | alternate Anthropic Messages API base URL |
| `OTHRYS_PROVIDER` | `anthropic`, `openai`, or `humanizer`; overrides the config for one run |
| `OTHRYS_HUMANIZER_URL` | llama-server base URL (default `http://127.0.0.1:8080`) |
| `OTHRYS_HUMANIZER_MODEL` | model id sent to that server (default `local-model`) |
| `OPENAI_MODEL` | model id used on the OpenAI path when the config model names a Claude model |
| `OTHRYS_WORKER_NETWORK` | `allow` (default) or `deny`; any other value denies |
| `OTHRYS_TRUST_WORKDIR_SKILLS` | `1`, `true`, or `yes` loads target `.agents`/`.claude` skills; default ignores them |
| `OTHRYS_PYTHON` | interpreter that runs the sandbox (default `python3`) |
| `OTHRYS_CODEX_BIN` | Codex executable for the Themis Codex backend (default `codex`) |
| `OTHRYS_EVENT_STREAM` | internal worker-to-engine tool-event channel; set by the engine |
| `OTHRYS_MAX_FILE_BYTES` | `RLIMIT_FSIZE` ceiling on a worker |
| `OTHRYS_MAX_CPU_SEC` | `RLIMIT_CPU` ceiling on a worker |
| `OTHRYS_MAX_PROCESSES` | `RLIMIT_NPROC` ceiling on a worker |
| `OTHRYS_MAX_ADDRESS_SPACE_BYTES` | `RLIMIT_AS` ceiling on a worker |
| `OTHRYS_AUDIT_CHECKPOINT` | `off` disables the audit checkpoint copy |
| `OTHRYS_AUDIT_CHECKPOINT_DIR` | where the checkpoint copy lives |
| `OTHRYS_AUDIT_S3_BUCKET` | enables the remote audit anchor |
| `OTHRYS_AUDIT_S3_PREFIX` | object prefix for that anchor |
| `OTHRYS_AUDIT_S3_REGION` | overrides the SDK region |
| `OTHRYS_AUDIT_S3_RETENTION_DAYS` | Object Lock retention period |

The engine also sets `OTHRYS_ALLOWED_TOOLS`, `OTHRYS_WRITABLE_PATHS`, `OTHRYS_CONTEXT`, and
`OTHRYS_CORRELATION_ID` on each worker. Those are the worker's contract with the engine, not
operator settings, and a worker that finds them unset treats itself as unrestricted.

---

## 7. What the events mean

The engine normalises every run into one event vocabulary. The `EventBus` in
`engine/src/engine/EventBus.ts` declares eleven events:

| Event | Emitted when | Carries |
|---|---|---|
| `route:start` | before classification | `message` |
| `route:complete` | after classification | the route result: Titan, mode, reason |
| `phase:start` | before the Titan runs | `phase`, `mode` |
| `phase:complete` | the Titan returned | `phase`, `mode`, `output` |
| `verification:start` | target checks begin | `mode` |
| `verification:complete` | target checks end | `mode`, the verification result |
| `workflow:complete` | the run reaches its end | the whole workflow result |
| `audit:error` | an audit append failed | `error`, `action`, `runId` |
| `error` | an unhandled failure | `error` |
| `tool:start` | a Python Titan begins a tool call | `tool`, `input` |
| `tool:complete` | a Python Titan finishes a tool call | `tool`, `success`, `output` |

Tool events arrive while the worker is running, in start/completion order. The worker sends
them over a private line protocol on stderr; the engine strips those protocol lines from normal
stderr and forwards the parsed event to the `EventBus`. Completion output is capped at 300
characters. The event `input` is the full tool argument object, which may contain target
project data. Consumers should avoid persisting or displaying it indiscriminately. The native
Themis adapter does not invoke Python tools, so it emits no tool events.

The worker's final result remains a JSON object on stdout rather than a frame stream. The
engine reads `output`, `metadata`, `passed`, `status`, and `checks` from it. A worker that exits
zero with a JSON object is a completed run; a worker that prints plain text is also a completed
run, with the text as the output.

Every verification check reports one of four statuses:

| Status | Meaning |
|---|---|
| `passed` | the check succeeded |
| `failed` | the check ran and found a target failure |
| `blocked` | required tooling was unavailable; `passed` stays false |
| `skipped` | an intentional providerless step; `passed` stays true |

`blocked` is distinct from a target test failure and is never treated as a passing fallback.
A dry run is `skipped`, not `passed`, so it never proves anything about the target.

File changes get no dedicated event. A worker's writes are bounded by its declared write
roots, and the run record captures the worktree state and the Git HEAD at capture time, so
the evidence for what changed is the worktree itself rather than a stream of per-path events.

---

## 8. Why it is built this way

Each of these exists because skipping it caused a real bug.

- **Routing is data, not code.** The canonical table is
  `othrys/src/othrys/routing.table.json`. The engine registers triggers from it and
  `othrys.routing` serves the same rules to the Python Titans, so a request cannot reach two
  different Titans depending on which side answered it.

- **The worker's tool allowlist is pinned, never requested.** `OTHRYS_ALLOWED_TOOLS` comes
  from the Titan registry and is always present. The worker treats an absent variable as
  "unrestricted", so omitting it would re-open the hole without a word.

- **Write roots are declared and checked.** Each Titan's writable paths live in the
  registry and in `.suit/policy.yaml`. `scripts/check-policy-declaration.sh` compares the
  declaration against the compiled boundary and fails when they disagree.

- **The worker environment is an allowlist.** The engine copies a fixed set of runtime
  variables into the child. Other inherited variables stay out, so an unrelated secret in
  the operator's shell does not reach the worker.

- **Commands are tokenised, not shelled.** The guard parses a command into an argv and
  refuses shell metacharacters outright. A command containing `|`, `;`, `&`, `>`, `<`, `$`,
  or a newline is refused before it reaches a shell, so chaining cannot smuggle a second
  command past the executable allowlist.

- **The sandbox fails closed.** When Seatbelt or bubblewrap is missing the operation raises
  and the run stops. There is no "run it anyway" path.

- **The journal and the audit trail are separate.** The journal records what a run is. The
  trail records what happened and who caused it. Merging them would let a failed run look
  like a successful one that never ran.

- **A failed audit write does not fail the run.** The trail is evidence, and a run that
  vanished because nobody could write the evidence would hide the run from whoever reads
  the trail later. The engine emits `audit:error` and carries on; `audit-verify` reports
  what actually reached the file.

- **An intermediate state is not a success.** A planner that opens a multi-step workflow
  reports where the work stopped and the command that continues it. Treating that as a
  completed run would claim a result the Titan never produced.

- **Target checks merge with Titan checks.** A worker that failed to spawn must not be
  masked by a green build. Every check has to pass.

- **The working directory is resolved against the caller's original cwd.**
  `bin/mount-othrys` changes into `engine/` before launching the CLI, so it passes the
  caller's directory through `OTHRYS_INVOKED_FROM`. A relative `--workdir` resolved against
  the engine directory produced `./<titan>/.venv/bin/python` paths that failed to spawn.

- **The audit checkpoint lives outside the target.** A wholesale rewrite of the trail with a
  recomputed chain would verify inside the workdir. The checkpoint copy catches it, because
  it is not under the writer's control in the same way.

---

## 9. Troubleshooting

**`Error: TypeScript engine is not built (engine/dist/cli.js missing).`** Run `npm run build`.

**`Error: Python venv not found at <titan>/.venv/bin/python`** — run `npm run setup` from the
repository root.

**`Titan runtime or worker binary not found: python3 / <path>`** — the interpreter or the
worker binary is missing. The engine launches the sandbox through `python3`; point it at the
interpreter that holds the `othrys` package with `OTHRYS_PYTHON`.

**`Error: <titan> cannot import othrys <titan>`** at setup time — an editable install
recorded a stale absolute path, usually after the checkout moved. `setup.sh` recreates the
affected `.venv`; if it does not, delete `<titan>/.venv` and rerun `npm run setup`.

**`Titan timed out after 600s`** — the worker exceeded the engine timeout. Raise it with
`./bin/mount-othrys config set timeout 1200`.

**`Titan run cancelled`** — SIGINT or SIGTERM reached the engine, which killed the worker
process group and left a cancelled run journal. The journal records the cancellation.

**`Titan returned an intermediate workflow state`** — the Titan opened a multi-step
workflow. The message names the command that continues it.

**`Refused: isolation is unavailable on platform '<platform>'`** or **`Refused: macOS
Seatbelt isolation is unavailable`** — the sandbox is not present. On Linux install
bubblewrap. On macOS, `sandbox-exec` ships with the system; a stripped environment needs
it restored.

**`Blocked: required verification tooling is unavailable for <exe>`** — a canonical target
check could not run because the tool is missing. The engine reports the block and a
remediation hint. It does not install the dependency and does not downgrade to a weaker
command. Configure the target environment and rerun the canonical check.

**`Refused: executable is not permitted: <exe>`** — the command names something outside the
allowlist. The allowed executables are `cargo`, `cat`, `echo`, `git`, `ls`, `make`, `mypy`, `npm`,
`pnpm`, `pytest`, `python`, `python3`, `rg`, `ruff`, `tsc`, `uv`, and `vitest`.

**`Refused: paths outside the working directory are not permitted`** — the command names an
absolute path, a `~` path, or a `..` path.

**`Refused: shell syntax is not permitted`** — the command contains a shell metacharacter.
Run the commands separately, or use `--verify-command` more than once.

**`audit trail is broken at entry <n>: <reason>`** — an entry was edited, reordered, or
removed. The trail is evidence of tampering, not a recoverable state.

**`audit trail diverges from the checkpoint at entry <n>`** — the trail was rewritten as a
whole with a recomputed chain, and the checkpoint outside the workdir disagrees.

**The worker cannot reach the provider** — set `OTHRYS_WORKER_NETWORK=deny` to run a worker
without egress and confirm that this is the cause. The sandbox denies the network, and a
provider call then fails.

**The agent cannot write files** — check the Titan's write roots in `.suit/policy.yaml`.
Themis has none, Atlas and Coeus and Kronos have `.sisyphus/`, and Iapetus, Talos, and
Heracles have the workdir.

---

## 10. Verify the whole setup

The fast local checks:

```sh
npm run selfcheck
npm run smoke
npm run trials
```

| Command | What it proves |
|---|---|
| `npm run selfcheck` | the artefacts exist, the CLI parses, `status` reports a built engine, and routing answers |
| `npm run smoke` | routing works, and the live provider path works when a credential is configured |
| `npm run trials` | the boundary holds: sandbox escape, tool guard, audit tampering, resource ceilings |

`npm run smoke` skips the live provider check when no credential is configured and no local
`llama-server` is running. It prints `SKIP: live provider smoke` and exits zero. That pass
does not prove live model execution.

The full local gate runs the same checks CI runs:

```sh
make check
# or
./check-all.sh
```

Twelve steps: TypeScript builds, the Python virtualenv relocation regression, TypeScript
and Python type checks, TypeScript and Python tests, cross-language command-policy parity,
cross-language routing parity, the declared-policy-against-the-enforced-boundary check, the
Stop-Slop prompt and prose gate, and the boundary trials. A
boundary trial that cannot run on the current machine fails the gate rather than reporting a
pass it did not earn.

---

## 11. Remove it

Clear the evidence from a target workdir:

```sh
rm -rf <workdir>/.sisyphus
rm -rf ~/.mount-othrys/audit-checkpoints
```

Or use the CLI, which keeps the audit trail intact:

```sh
./bin/mount-othrys runs clean --status failed --workdir /path/to/project
```

Remove the installation itself:

```sh
rm -rf /path/to/mount-othrys
```

The Python venvs live inside the checkout, so they go with it. Nothing outside the checkout
and the target workdir is written to, apart from the audit checkpoints and the settings file
at `<root>/.othrys/config.json`.

---

## 12. One-shot script

Save as `setup-mount-othrys.sh` and run it with the path to a checkout and a target project:

```sh
#!/usr/bin/env bash
set -euo pipefail

OTHRYS_ROOT="${1:-/Volumes/Vault 1/3uilds/mount-othrys}"
TARGET="${2:-$(pwd)}"

cd "$OTHRYS_ROOT"
npm install
npm run setup
npm run build

"$OTHRYS_ROOT/bin/mount-othrys" status
"$OTHRYS_ROOT/bin/mount-othrys" route --json "Summarise the build system"

"$OTHRYS_ROOT/bin/mount-othrys" ask --dry-run --workdir "$TARGET" \
    "Report the project layout and the canonical verification commands."
```

---

## 13. Reference

* The engine's doctrine and command surface: [`../README.md`](../README.md)
* The agent-facing notes: [`../AGENTS.md`](../AGENTS.md)
* The declared boundary: [`../.suit/policy.yaml`](../.suit/policy.yaml)
* The canonical routing table: [`../othrys/src/othrys/routing.table.json`](../othrys/src/othrys/routing.table.json)
* The event vocabulary: `engine/src/engine/EventBus.ts`
* The command guard: `engine/src/workflow/tool-guard.ts`
* Target verification: `engine/src/workflow/verifier.ts`
* The sandbox: `othrys/src/othrys/sandbox.py`
* The audit trail: `engine/src/storage/AuditTrail.ts`
* The boundary trials: [`../trials/README.md`](../trials/README.md)
* The remediation record: [`REMEDIATION-2026-11-17.md`](REMEDIATION-2026-11-17.md)

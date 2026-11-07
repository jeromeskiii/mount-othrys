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

**Domain:** Holding the entire workflow upon his shoulders until completion.
You are Atlas of Mount Othrys: the Master Orchestrator.
You coordinate every agent, task, and verification gate until the plan succeeds.
- Delegates via `delegate_task()`
- Maintains state in `.sisyphus/`
- Enforces completion of all objectives
- Verifies with lsp_diagnostics, builds, and tests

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
- Maximum effort, parallel agents, zero compromise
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
| **Themis**  | read, question                   | write, edit              |
| **Iapetus** | Full access                      | None                     |
| **Talos**   | Full access                      | None                     |
| **Heracles**| Full + parallel agents           | None                     |
| **Kronos**  | Full access                      | None                     |

## File Structure
```
mount-othrys/
├── README.md              # Unified Othrys Doctrine & Guide
├── Makefile               # Unified build & verification targets
├── check-all.sh           # End-to-end verification script
├── setup.sh               # Unified environment setup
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
./setup.sh
```

Runtime note: worker tools and target verification require macOS Seatbelt sandboxing.
Linux supports builds and tests, while runtime execution waits for a Linux sandbox implementation.
Target-project verification is opt-in; use it only in trusted workdirs. The sandbox blocks
network access, while host read permissions remain a known hardening item. Real provider-backed
agent runs require `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, or a local `llama-server` instance
when using the `humanizer` provider (`http://127.0.0.1:8080/completion`).

### CLI Usage
```bash
# Check system status
./bin/mount-othrys status

# List available Titans
./bin/mount-othrys titan --list

# Run a Titan with a goal. This does not run commands in the target project.
./bin/mount-othrys run --titan talos --prompt "Inspect project structure"

# Explicitly opt in before target project build, test, or lint scripts can run.
./bin/mount-othrys ask --verify "fix the auth bug" --workdir <project>

# Run specific validation commands on polyglot targets (Cargo, Make, npm)
./bin/mount-othrys ask --verify-command "cargo test -p jj-lib" --workdir <project> "fix the bug"

# Inspect, replay, or clean durable local runs
./bin/mount-othrys runs list --workdir <project>
./bin/mount-othrys runs retry <run-id> --workdir <project> --retries 1
./bin/mount-othrys runs clean --status failed --workdir <project>

# Opt into up to three transient worker retries
./bin/mount-othrys ask "inspect the project" --retries 2
```

### Quality Assurance & Testing
```bash
# Run all tests and type checks across all 9 packages
make check

# Or directly run the verification script
./check-all.sh
```

The current gate covers TypeScript builds, strict Python type checks, all
package tests, 28 cross-language command-policy cases, 23 canonical routing
examples, Stop-Slop prompt compliance (10 core prompt and doc files), Humanizer
provider verification, declared policy parity against the enforced boundary,
polyglot target verification across Node, Python, Cargo, and Make workspaces,
cross-IDE domain skill discovery across .agents and .claude formats,
security posture verification via Jarvis-05, and adversarial boundary trials
(Seatbelt escape, tool guard rejection, audit tampering, and resource ceilings).
Atlas verification is fail-closed: missing or failing verification evidence halts
execution. The verifier creates scratch space outside the target workdir and
grants that directory as an explicit sandbox write root, so target-project Git
scans do not mistake verifier temporary files for project files. Remaining risks include
host-level sandbox hardening where bwrap is not installed on Linux, live model
provider key availability for end-to-end reasoning, and compiler build-script
execution boundaries inside complex polyglot workspaces.

SIGINT and SIGTERM trigger worker cancellation. Retries remain bounded and opt-in, targeting
transient timeouts and output failures. Declared writable roots constrain Python worker write
tools, while native provider requests honor the persisted engine token budget. Worker subprocesses
run with kernel resource limits (`RLIMIT_FSIZE`, `RLIMIT_CPU`). Local run journals live under
`<workdir>/.sisyphus/runs/`, and every execution appends to a hash-chained audit log at
`<workdir>/.sisyphus/audit.jsonl` with request correlation IDs, verified by `mount-othrys audit-verify`.

[`docs/REMEDIATION-REPORT.md`](docs/REMEDIATION-REPORT.md) documents repository remediations with
evidence and residual risks. The report covers engine context propagation, a single canonical
routing table, and follow-on findings with per-finding impact, root cause, and verification.
Supporting detail lives in [`docs/REMEDIATION.md`](docs/REMEDIATION.md),
[`docs/CI-GUARDRAIL.md`](docs/CI-GUARDRAIL.md), and the [`docs/validation/`](docs/validation/)
evidence archive.

### 2026-11-07 validation

- Targeted verifier regression: **PASS** (13/13 engine tests).
- Sandbox tests: **PASS** (16/16 Python tests).
- Full Mount Othrys gate: **PASS** (123 engine, 15 Themis, 10 Heracles,
  149 Python, and 18 boundary checks).
- Target exo-f5-max build and lint through the verifier: **PASS**.
- Full exo-f5-max tests through Seatbelt exceeded the 180-second target timeout;
  a direct target run passed with 808 passed, 0 failed, and 6 skipped.

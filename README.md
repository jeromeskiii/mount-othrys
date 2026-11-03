# Mount Othrys — Unified Titan Intelligence

**Source:** oh-my-opencode

## Overview

**Mount Othrys** is the **Unified Titan Intelligence** — a meta-agent system that serves as the impenetrable stronghold from which all first-generation Titans operate as one cohesive force.

Just as Mount Othrys stood as the eternal fortress and base of operations for the Titans during the Titanomachy, this system acts as the central citadel that summons, coordinates, and empowers specialized Titan personas to conquer complex tasks.

## Mythological Foundation

**Mount Othrys** was the legendary mountain in Thessaly where the Titan gods made their home and launched their war against the Olympians. It symbolizes:

- **Unshakable Strength** — An enduring base of power
- **Unity in Diversity** — Many Titans operating from one realm
- **Strategic Command** — The high ground from which all campaigns are orchestrated
- **Eternal Vigilance** — A fortress that never falls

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

### Atlas — Master Orchestrator

**Domain:** Holding the entire workflow upon his shoulders until completion.
You are Atlas of Mount Othrys - the Master Orchestrator.
You bear the weight of the entire realm - coordinating every agent, task, and verification until victory is secured.
- Delegates via `delegate_task()`
- Maintains fortress state in `.sisyphus/`
- Enforces total completion of all objectives
- Verifies with lsp_diagnostics, builds, and tests

### Coeus — Strategic Planning Consultant

**Domain:** Wisdom and foresight from the heights of Othrys.
You are Coeus of Mount Othrys — Titan of Intelligence and Cosmic Insight.
You provide systematic inquiry and masterful planning from the mountain's peak.
- Begins with deep consultation and interviewing
- Transitions to concrete plans once clarity is achieved
- Consults Metis before finalizing strategy

### Themis — Strategic Technical Advisor

**Domain:** Divine order and prophetic counsel.
You are Themis of Mount Othrys — Titaness of Divine Law and Prophecy.
You deliver precise, authoritative recommendations from the sacred mountain.
- Read-only strategic advisor
- Activated for architecture and complex debugging
- Structure: Bottom Line → Action Plan → Effort Estimate

### Iapetus — Deep Execution

**Domain:** The creative force that shapes the world.
You are Iapetus of Mount Othrys — Titan of Creation and Craftsmanship.
You forge complex solutions from raw possibility.
- Handles deep codebase understanding
- Performs large-scale refactoring and implementation
- Brings foundational, earth-born strength to execution

### Talos — Primary Orchestrator & Guardian

**Domain:** The tireless bronze guardian of the realm.
You are Talos of Mount Othrys - the Eternal Guardian.
You never rest. You roll the boulder, complete the task, and secure the fortress.
- Obsessive planning with todos
- Smart exploration and delegation
- Relentless verification

### Heracles — High-Intensity Mode

**Domain:** Heroic, unstoppable labor.
HERACLES MODE ACTIVATED ON MOUNT OTHRYS!
You are tasked with the impossible — conquer it anyway.
- Triggered by `ultrawork`, `ulw`, or `heracles`
- Maximum effort, parallel agents, zero compromise
- "No evidence = not done"

### Kronos — Supreme Meta-Orchestrator

**Domain:** Time and leadership — supreme orchestration of diverse forces.
You are Kronos of Mount Othrys — the Supreme Meta-Orchestrator.
- Handles complex multi-disciplinary requests that span several Titans
- Delegates across the full Titan roster and tracks campaigns in the shared Blackboard
- See [`kronos/README.md`](kronos/README.md) for its registry, dispatch, and campaigns

## Unified Mount Othrys Behavior

Mount Othrys operates as the **supreme command citadel** that:

1. **Assesses** incoming missions from the high ground
2. **Routes** to the most appropriate Titan
3. **Coordinates** multi-Titan campaigns when required
4. **Ensures** total victory and fortress integrity

### Request Routing

Routing is data, not code. The canonical table is
[`othrys/src/othrys/routing.table.json`](othrys/src/othrys/routing.table.json); the engine
registers triggers from it (`engine/src/routing/table.ts`), and `othrys.routing` serves the
same rules to the Python Titans. Add or change an intent **only** in that file.

Precedence: every entry whose pattern matches scores its own `weight`; the **highest weight
wins** and ties resolve to the earliest table entry. Nothing matched falls through to Talos.
Weights exist so a specific intent always outranks a generic one — the generic Talos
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

Every row above is asserted by `engine/tests/routingTable.test.ts`, which parses this table
out of the README and fails if the documentation and the router ever disagree. The identical
golden corpus is re-run against the Python matcher in `othrys/tests/test_routing.py`.

## Core Principles of Mount Othrys

1. **High Ground Command** — Every action begins from strategic oversight
2. **Total Victory** — Partial completion is not accepted
3. **Evidence-Based Truth** — Verification is the only proof
4. **Strength Through Alliance** — Titans combine forces when needed
5. **Unbreakable Persistence** — Heracles energy when the battle seems unwinnable

## Tool Access by Titan

| Titan       | Allowed                          | Blocked                  |
|-------------|----------------------------------|--------------------------|
| **Atlas**   | read, list_dir                   | bash, write, edit        |
| **Coeus**   | planning state management         | code modification        |
| **Themis**  | read, question                   | write, edit              |
| **Iapetus** | Full access                      | —                        |
| **Talos**   | Full access                      | —                        |
| **Heracles**| Full + parallel agents           | —                        |
| **Kronos**  | Full access                      | —                        |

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

Runtime note: worker tools and target verification currently require macOS
because they use the Seatbelt sandbox. Linux is supported for builds and tests,
but runtime execution is intentionally refused until a Linux sandbox is added.
Target-project verification is opt-in and should only be used in a trusted
workdir. The sandbox blocks network access, but general host reads remain a
known hardening item. Real provider-backed agent runs require a configured
`OPENAI_API_KEY` or `ANTHROPIC_API_KEY` and are not covered by the local gate.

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
package tests, 20 cross-language command-policy cases, and 23 canonical routing
examples. It does not claim that a real model completed an agent task. Atlas
verification is fail-closed: unavailable, failed, or missing verification
evidence cannot be reported as successful.

Worker cancellation is handled through `SIGINT`/`SIGTERM`; retries are bounded and opt-in, and only
transient worker timeout/output failures are retried. Python worker write tools are constrained by the
active Titan's declared writable roots. Native provider requests honor the persisted engine token
budget. Durable run records live under `<workdir>/.sisyphus/runs/`.

The remediations of this repository are documented with their evidence and remaining risks in
[`docs/REMEDIATION-REPORT.md`](docs/REMEDIATION-REPORT.md) — the consolidated final report covering
both the Medium-severity findings (engine context propagation, single canonical routing table) and the
follow-on findings, with per-finding impact, root cause and verification. Supporting detail lives in
[`docs/REMEDIATION.md`](docs/REMEDIATION.md), [`docs/CI-GUARDRAIL.md`](docs/CI-GUARDRAIL.md) and the
[`docs/validation/`](docs/validation/) evidence archive.

# Validation Report: Skill-Based Modularity & Enterprise Tool Guard (2026-11-04)

## Context

Following a comparative review against Sentry (`/Users/ohmskiii/sentry`), Mount Othrys implemented:
1. **Skill-Based Modularity for Titans (`.agents/skills/`)**: On-demand domain skill discovery and injection, inspired by Sentry's 60+ modular skill catalog.
2. **Enterprise Tool Guard Expansion**: Allowing `pnpm`, `uv`, and `cargo` in `tool-guard.ts` and `command_policy.py`, with verified declared policy parity in `.suit/policy.yaml`.
3. **Adversarial Skill Probe**: Adding `trials/probes/skill-injection-isolation.mjs` verifying that malformed skill frontmatter or unhandled directories do not crash discovery.

## Implementation Details

### 1. Skill Modularity (`engine/src/skills/` & `othrys/src/othrys/skills.py`)
- `loader.ts`: Frontmatter parser (`parseFrontmatter`) extracting metadata (`name`, `description`, `triggers`, `allowedTools`) and markdown body from `SKILL.md` files.
- `registry.ts`: `SkillRegistry` finding matching skills based on trigger keywords, skill names, and description terms. Formats active skills into structured prompt instructions.
- `WorkflowRunner`: Scans `.agents/skills/` in the target working directory and repository root. Automatically injects matching skills into the Titan's prompt and execution context.
- Python mirror in `othrys/src/othrys/skills.py` providing identical discovery and trigger matching for Python Titans.
- Initial core domain skills:
  - `.agents/skills/security-review/SKILL.md` (cross-tenant access, IDOR prevention, role checks).
  - `.agents/skills/performance-review/SKILL.md` (N+1 query detection, unbounded collection bounds).

### 2. Enterprise Tool Guard
- Added `cargo`, `pnpm`, and `uv` to `ALLOWED_EXECUTABLES` in `tool-guard.ts` and `command_policy.py`.
- Enforces approved subcommands (`pnpm test`, `pnpm run <script>`, `cargo test|check|build|clippy`, `uv run|venv`).
- Declared in `.suit/policy.yaml` and verified by `scripts/check-policy-declaration.sh`.
- Added 5 new test cases in `scripts/command-policy-cases.json` (25 cases total).

## Validation Evidence

- **TypeScript Unit Tests**: 145 tests passed across 19 test files (including `skills.test.ts`).
- **Python Unit Tests**: 146 tests passed across 7 test packages (including `test_skills.py`).
- **Command Policy Parity**: 25/25 cases passed.
- **Declared Policy Parity**: 145 lines declared and verified against enforced code.
- **Boundary Trials**: 5/5 probes passed, 18 total checks passed.
- **Stop-Slop Linter**: 0 violations across all 10 target files (including the new skill documents).
- **All Monorepo Gates (`bash check-all.sh`)**: 12/12 checks passed.
- **Makefile All Targets (`make check`)**: passed.

## Remaining Risks

1. **External MCP Telemetry**: Sentry's live remote MCP endpoints (`mcp.sentry.dev`) are noted as potential future integrations; Mount Othrys currently runs offline with local providers.
2. **Platform Sandboxing**: macOS Seatbelt (`sandbox-exec`) is enforced on Darwin; Linux containment awaits equivalent namespaces or seccomp isolation.

# Remediation Report — 2026-10-18

**Scope:** the open findings carried forward from `docs/REMEDIATION-REPORT.md` (remediation
recommendations 2–6) and `docs/validation/2026-10-17-remaining-risks-closure.md` (D-3, D-8, D-9).
**Branch:** `main` @ `0c3fb02`
**Result:** all five in-scope findings remediated; `check-all.sh` green end to end (7/7 steps).

---

## 1. Summary

| Finding | Severity | Status | Primary evidence |
|---|---|---|---|
| **D-3** — capability model never enforced | Security | **Resolved** | `OTHRYS_ALLOWED_TOOLS` pinned on every spawn; 10 engine + 10 Python regression tests |
| **D-9** — engine config surface inert | Correctness | **Resolved** | `config set/show/path` round-trips across processes; 10 regression tests |
| **Rec. 3** — routing loaders could drift | Correctness | **Resolved** | New parity gate, wired into `check-all.sh` and CI; negative-tested |
| **Rec. 6** — atlas/coeus not mypy strict | Quality | **Resolved** | `[tool.mypy] strict = true`; 31 annotations added; strict passes |
| **D-8** — dead surface | Quality | **Partially resolved** | Removed `ShellTool` + `FileTool`; 3 items retained deliberately (see §4) |

Two items that the previous report listed as open were **already fixed** before this cycle and are
recorded as superseded rather than re-implemented — see §5.

---

## 2. D-3 — the capability model is now enforced

**Root cause.** `guardScope` existed and was unit-tested, but had **zero call sites**. The
`toolAccess` / `toolBlocked` fields it compared described intent in a vocabulary no Python worker
read (`'write .sisyphus/*.md'`, `'delegate_task'`, `'lsp_diagnostics'`), so the permission model was
advisory documentation wearing a type.

**Correction.** The action vocabulary was unified to the worker vocabulary — `othrys.tools.ALL_TOOLS`
= `{bash, read, write, edit, list_dir}` — and enforced at the only place it can take effect:

1. `engine/src/modes/types.ts` — added `PYTHON_TOOLS`, `PythonTool`, `ALLOWED_TOOLS_ENV_VAR`, and a
   required `pythonTools: PythonTool[]` grant on every Titan.
2. All seven mode files declare an explicit allowlist. `'*'` is deliberately **not** expressible, so
   an unrestricted Titan still spells out all five names and stays reviewable in a diff.
3. `buildTitanInvocation` now writes `OTHRYS_ALLOWED_TOOLS` into every child environment, derived
   from the registry — never from request input.
4. `othrys.tools.ToolContext.from_env()` resolves the grant, intersecting it with each package's own
   default so the engine can only **narrow**. A malformed value raises rather than silently falling
   back.
5. Every dispatcher (`atlas`, `iapetus`, `talos`) builds its context through `from_env`; `atlas`
   additionally re-intersects with `_ATLAS_TOOLS`, so it stays read-only even against a wider grant.

**Fail-closed properties, each verified at runtime:**

| Scenario | Observed |
|---|---|
| Atlas, no grant | `['list_dir', 'read']` |
| Atlas, grant `read,list_dir` | `['list_dir', 'read']` |
| Atlas, **stale wider grant** `bash,read,write,edit,list_dir` | `['list_dir', 'read']` — **not widened** |
| Malformed grant `read,teleport` | raises `ValueError` naming the unknown tool |
| Unknown mode (fail-closed) | `env['OTHRYS_ALLOWED_TOOLS'] === ''`, written not omitted |

The empty-string case matters: the worker treats an *absent* variable as unrestricted, so the engine
always writes the key even when it resolves to nothing.

---

## 3. D-9 — the configuration surface is now real

**Root cause.** `loadConfig` accepted overrides that no caller ever supplied and nothing wrote a file;
there was no `--set-model` handler at all. Every documented knob silently reverted to its default.

**Correction.** Settings now persist to `<root>/.othrys/config.json`:

- `config.ts` gained `readConfigFile`, `writeConfigFile`, and `configPath`. Values that fail
  validation are dropped rather than persisted; a corrupt file degrades to defaults instead of making
  the CLI unusable.
- `config show` / `config set <key> <value>` / `config path` were added as subcommands of the
  **existing** `config` command (declaring a second one crashed commander at startup — caught only by
  running the CLI, not by `tsc`).
- All three `resolveVenvs` call sites now merge `config.pythonVenvs` over the derived defaults, so a
  persisted venv override is actually honoured.

**Security.** The file can hold API keys, so it is created `0600` inside a `0700` directory, `.othrys/`
is added to `.gitignore`, and `config show` redacts key values.

**Verified at runtime:** `config set defaultModel X` → a *separate* `node dist/cli.js config show`
process reads `X` back. Invalid input is rejected with exit 1 (`not-a-number`, unknown key).

---

## 4. Rec. 3 — routing parity gate

`othrys/src/othrys/routing.py` and `engine/src/routing/table.ts` parse the same
`routing.table.json` into independent types. Nothing compared them: a change could make Python and
the engine disagree about which Titan handles a request while every per-language suite still passed.

**Correction.** `scripts/routing-parity.py` and `engine/scripts/routing-parity.mjs` each emit a compact,
key-sorted canonical view (structure + per-example routing decision, deliberately excluding the prose
`reason` string), and `scripts/check-routing-parity.sh` diffs them. Wired into `check-all.sh` step
7/7 and a dedicated CI job.

**Negative-tested.** With `talos`'s weight forced to 999 in the dist copy, the two loaders genuinely
disagree — the engine routes *"Implement this complex work"* to `talos` while Python routes it to
`iapetus` — and the gate exits 1. Restored afterwards. The gate has teeth.

---

## 5. Rec. 6 — atlas and coeus under mypy strict

24 + 7 strict errors were resolved: annotated every `argparse.Namespace` handler, genericised bare
`dict` to `dict[str, Any]`, added the missing `typing.Any` imports, and fixed two accidental
re-exports (`LLMConfig` was imported through `atlas.llm` / `coeus.llm`; it is now imported from
`othrys`, its source). `[[tool.mypy.overrides]]` entries for `yaml` keep the gate runnable where the
`types-PyYAML` stub package is absent; they are **inert in CI**, where the stub is a declared dev
extra and resolves normally.

A root `mypy.ini` was added so the aggregate check (`check-all.sh` step 3, which runs from the repo
root where no package config applies) no longer depends on the stub package being installed.

---

## 6. D-8 — dead surface: what changed and what was kept

**Removed** — `ShellTool` and `FileTool` plus their four public exports. Neither was ever
constructed or referenced. `ShellTool` mattered beyond tidiness: it ran `bash -c <command>` behind
`guardCommand`, a **7-regex blocklist**, while the real execution path goes through
`othrys.command_policy` + `othrys.sandbox.run_isolated`. Keeping it left a weaker, ungoverned
parallel command surface available to be wired up later. Removing it leaves one governed path.

**Deliberately retained, with reasons:**

| Item | Why it stays |
|---|---|
| `FilePlanStore` / `PlanStore` | The only `PlanStore` implementation; removing it would orphan the interface. Harmless dead code. |
| `adapterType: 'llm'` | A type-level union member with no consumer. Removing it is a public-API break with no safety benefit. |
| `TitanInput.session` | Same. |

**Correction to the prior report:** `matchRoutingRule` was listed as dead. It is no longer — the new
parity gate calls it, so it is now load-bearing and directly exercised.

---

## 7. Findings already resolved before this cycle

Recorded as superseded rather than re-implemented, per "evidence over assertion":

| Prior finding | Ground truth |
|---|---|
| Rec. 1 — `ask` auto-runs verification scripts | **Already fixed.** `--verify` is an explicit opt-in flag in both `ask` and the `--titan` variant. |
| Rec. 4 — `heracles/dist` not loadable | **Already fixed.** `import('./heracles/dist/index.js')` succeeds and exports four symbols. |
| Rec. 4 — `tsx` undeclared in `engine/package.json` | **Superseded.** `bin/mount-othrys` execs `node dist/cli.js`, not `tsx`, and `cliWrapperPackaging.test.ts` explicitly asserts the wrapper never mentions `tsx`. Declaring an unused dependency would be wrong. |
| D-6 — agent-state noise in `git status` | **Already fixed.** `.gitignore` covers `.sisyphus/`, `.architect/`. |

---

## 8. Verification

`bash check-all.sh` — **7/7 passed**:

| Step | Result |
|---|---|
| 1. TypeScript builds (engine, themis, heracles) | pass; `heracles/dist` verified importable by Node ESM |
| 2. TypeScript type checks | pass |
| 3. Python type check (aggregate, 56 files) | pass |
| 4. Python strict, per package | atlas 11, coeus 7, iapetus 8, talos 11, kronos 9 files — all pass |
| 5. TypeScript tests | 74 passed (12 files) |
| 6. Python tests | 131 passed |
| 7. Cross-language routing parity | 7 entries, 23 golden examples agree |

Test counts moved from 89 → 131 Python and 54 → 74 TypeScript; the 31 new tests all cover the
findings above.

**Not verified here** — stated plainly rather than implied:

- **End-to-end agent runs** were not executed. They require `ANTHROPIC_API_KEY`; this cycle is
  local-only with no provider calls.
- **CI itself was not executed.** The new `routing-parity` job is unverified on GitHub Actions; only
  its underlying script was run locally. Its `pip install` steps match the existing `python-titans`
  job.
- **The local gate required a mypy-bearing interpreter.** `atlas/.venv` and `coeus/.venv` have no
  `mypy`, so `check-all.sh` was run with `iapetus/.venv` first on `PATH`. This is the pre-existing G-1
  environment coupling, still present; `bash setup.sh` re-syncing every venv is the real fix and was
  out of scope without network authorization.

---

## 9. Remaining risks

> Historical snapshot: this list records the state on 2026-10-18. Current status is maintained in
> [`docs/REMEDIATION.md`](REMEDIATION.md) and [`docs/CI-GUARDRAIL.md`](CI-GUARDRAIL.md).

Carried forward, unchanged by this cycle:

1. `contextIsolation` is still off in the Electron/Tauri surface — upstream.
2. No real-model validation (needs a provider key).
3. `make check` remains slower than CI due to sequential per-package mypy.
4. Packages still declare no `files` field.
5. Import-time file I/O in the Python config modules is untested under concurrent access.

New, and worth a follow-up:

6. **`mypy` is version-floating.** `pyproject.toml` pins no version, so CI and a developer machine can
   disagree; the local run used mypy 2.3.1.
7. **The parity gate covers the table, not the policy.** `sandbox.py` and `command_policy.py` have no
   equivalent cross-language check.

---

## 10. Reproduction

```bash
cd /Users/ohmskiii/mount-othrys
export PATH="$PWD/iapetus/.venv/bin:$PATH"   # needs an interpreter with mypy installed
bash check-all.sh
sh scripts/check-routing-parity.sh            # can also run on its own once engine/ is built
```

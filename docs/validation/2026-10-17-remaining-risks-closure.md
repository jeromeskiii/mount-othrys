# Remaining Risks & Small Findings — Closure, October 17, 2026

## Scope

The residual risks recorded in [`2026-10-17-local-p0-remediation.md`](2026-10-17-local-p0-remediation.md),
minus R2 (kept as designed) and R4 (no credentials available), plus the small open findings D-2, D-4,
D-5, D-6 and D-7:

| ID | Item | Severity |
|---|---|---|
| **R1** | `engine/package-lock.json` declared an out-of-repo dependency the manifest does not | High |
| **R3** | A build break was caught only by the gates, never by a test | Medium |
| **D-2** | `heracles/dist` was not loadable by Node ESM (extension-less specifier) | Medium |
| **D-4** | A Python failure path printed a raw traceback on the engine's stdout | Medium |
| **D-5** | README advertised a non-existent `Coordinator` Titan | Low |
| **D-6** | `.sisyphus/`, `.architect/` and `Icon\r` were untracked noise | Low |
| **D-7** | Atlas `objective` over-captured phase bodies; the last phase absorbed trailing sections | Low |

**Deliberately out of scope:** D-3 (`guardScope` wiring), D-8 (dead surface), D-9 (inert config) — all
still open, see *Residual risks*. Nothing was pushed; the pre-existing untracked agent state was not
committed (it is now ignored instead).

## R1 — the lockfile declares a dependency the manifest does not

### Root cause

`engine/package-lock.json` still declared `"@core/exec-core": "file:../../governed-runtime/packages/exec-core"`
at its root (lines 12, 25–34, 35–38) while `engine/package.json` declares no such dependency — and nothing
in `engine/src` imports it. `npm ci` resolves the lockfile graph verbatim, so it reached outside the
repository on every machine that lacks that path. The "any npm install plans to remove 54 packages"
hazard was a second, environmental cause: this machine exports `NODE_ENV=production`, which npm 11 maps
to `omit=dev`, and 54 is exactly the dev-only installed node count. `~/.npmrc` contains only the registry
line.

### Correction

- Regenerated with `npm install --package-lock-only --include=dev --no-audit --no-fund --prefer-offline`
  in `engine/`: the diff is **15 deletions** — precisely the three exec-core fragments — and no other
  change (typescript 5.9.3, vitest 3.2.4, @types/node 22.20.1 unchanged).
- `AGENTS.md` gains a law: TypeScript-package installs always pass `--include=dev`.

### Verification

| Check | Command | Result |
|---|---|---|
| Diff is only the exec-core excision | `git diff engine/package-lock.json` | 15 deletions, 3 fragments, nothing else |
| No stale references | `grep exec-core\|governed-runtime engine/package-lock.json` | 0 hits |
| Lockfile/manifest sync | `npm ci --dry-run --include=dev` (engine/) | **exit 0** |
| Clean-room install proof | copy `package.json` + lockfile to a scratch dir, `npm ci --include=dev` | **exit 0**, 56 packages, `tsc` + `vitest` present, no `@core/` |
| Repository gates | `./check-all.sh`, `make check` | exit 0 |

## R3 — build breaks are now detected at test level

`engine/tests/buildContract.test.ts` runs the real `npm run build` (120 s timeout) and asserts the
declared entry points exist: `dist/cli.js`, `dist/index.js`, `dist/index.d.ts`, and the synced
`dist/routing/routing.table.json`. Nothing else in the suite invoked the build end to end; the packaging
test pinned the build script only as a string.

| Check | Result |
|---|---|
| Clean run | **pass** (1.18 s) |
| Negative control — injected `TS2322` in `engine/src/__build-contract-check.ts` | test **failed** (exit 1) |
| Revert (file removed) | **pass** again |

The test also runs inside CI's `npm test` step, so a build break now fails a unit run, not only the gate.

## D-2 — `heracles/dist` loadable under Node ESM

### Root cause

`heracles` ships as ESM and declares `dist/index.js` as its entry, but four relative specifiers lacked
`.js` extensions (`heracles/src/index.ts:1-3`, `heracles/src/heracles/index.ts:234`) and
`moduleResolution: "bundler"` emitted them verbatim. Node ESM performs no extension guessing, so the
declared entry could not be imported.

### Correction

- `.js` extensions on the four specifiers; `heracles/tsconfig.json` moves to `module`/`moduleResolution`
  `NodeNext` (mirroring `engine`), so a dropped extension now fails the build.
- `src/**/*.test.ts` excluded from the build, so `dist/` no longer ships the test file.
- `check-all.sh` step 1 imports `heracles/dist/index.js` after building, so this class cannot regress
  invisibly again.

### Verification

| Check | Result |
|---|---|
| Pre-fix import | `ERR_MODULE_NOT_FOUND: Cannot find module '…/heracles/dist/heracles/index'` |
| Post-fix import | **exit 0** — exports `EXECUTOR_MESSAGE, HOOK_NAME, KEYWORD_PATTERNS, PLANNER_MESSAGE, createHeraclesHook` |
| heracles vitest | 10/10 pass |
| Gate smoke | runs in both gates, passing |

## D-4 — clean failure output instead of raw tracebacks on stdout

### Root cause

`talos` and `kronos` CLIs had no error handling at all, and `atlas`/`iapetus`/`coeus` caught only
`FileNotFoundError`/`RuntimeError`, so any other exception escaped as a raw traceback. The engine bridge
then forwarded the worker's stderr **verbatim as `output`**, and the CLI printed it with `console.log` —
placing the traceback on stdout. Pre-fix evidence (captured): `ask --titan talos` without an API key
printed the full traceback on stdout with an empty stderr; the direct Python run printed the traceback
on stderr.

### Correction

- A catch-all `except Exception` at each Titan CLI's dispatch: one clean line on stderr (atlas and
  iapetus keep their structured-JSON error convention), exit 1, never a raw traceback.
- `summarizeFailure()` in `python-bridge.ts`: the check detail is the last meaningful stderr line; the
  full text stays in `metadata.stderr`; `output` falls back to `Titan failed (exit code N)` instead of
  echoing stderr.
- `ask` and `route --execute` report failure output and check details via `console.error`; stdout keeps
  only the classification line and successful output. (`--json` documents keep full detail — disclosed.)

### Verification

| Check | Result |
|---|---|
| Pre-fix probe (engine) | traceback on stdout, stderr empty |
| Post-fix probe (engine) | stdout = classification only; stderr = `Titan failed (exit code 1)` + `✗ spawn: Error: RuntimeError: ANTHROPIC_API_KEY not set…`; exit 1 |
| Post-fix probe (Python direct) | stdout empty; stderr = one line `Error: RuntimeError: ANTHROPIC_API_KEY not set…`; exit 1 |
| New tests | `test_talos_cli_errors`, `test_kronos_cli_errors`, `test_atlas_cli_errors`, `test_iapetus_cli_errors`, `test_coeus_cli_errors`; engine `titanFailureOutput.test.ts` (2) — all pass |
| Suites | Python 115 pass; engine 54 pass |

## D-5 — the phantom Coordinator is gone

- `README.md`: the `Coordinator` row is removed from the hierarchy table (back to the seven real Titans)
  and the `Coordinator` section is replaced by a grounded `Kronos — Supreme Meta-Orchestrator` section
  pointing at `kronos/README.md` — fixing the previously missing Kronos breakdown.
- The functional legacy aliases stay: `engine/src/modes/registry.ts` (`coordinator → kronos`) and
  `othrys/src/othrys/routing.table.json` ("coordinator" pattern) are routing compatibility, not a Titan.
- Safe by construction: `routingTable.test.ts` parses only the quoted Request-Routing table, and the
  Python conformance tests read only the JSON table; the full suites pass. `grep Coordinator README.md`
  → no hits.

## D-6 — agent runtime state is ignored

- `.gitignore` gains `.sisyphus/`, `.architect/` and `/Icon[[:cntrl:]]`. The POSIX class matches the
  CR-suffixed `Icon\r` while leaving a legitimately named `Icon` trackable.
- Verified: `git check-ignore -v` reports all three; `git check-ignore Icon` exits 1 (not ignored);
  `git status --short` no longer lists them. Nothing was committed from these directories.

## D-7 — Atlas plan-parsing boundaries

### Root cause

`_OBJECTIVE_RE` ended only at the next H2 heading, so `### Phase N` sections were captured into the
objective; `_split_phases` ran the last phase's body to EOF, absorbing trailing `##` sections — whose
bullets could even register as verifications.

### Correction

- Objective lookahead adds the numbered-phase heading (`\n###\s+Phase\s+\d+`).
- The last phase's body now ends at the next `\n##` section instead of end-of-file.

### Verification

| Check | Result |
|---|---|
| New regression tests, pre-fix | 2 failed — objective contained `### Phase 1 …`; `None material` leaked into verifications |
| Same tests, post-fix | pass |
| Suites | atlas pytest + full gates pass |

## Full repository validation

`./check-all.sh` — **exit 0**; `make check` — **exit 0**:

| Suite | Before | After | Result |
|---|---|---|---|
| TypeScript builds (engine, themis, heracles) + heracles load smoke | run | run | PASS |
| TypeScript typecheck (3 packages) | run | run | PASS |
| mypy aggregate + per-package strict | PASS | PASS | PASS |
| engine tests | 51 | **54** | PASS |
| themis tests | 15 | 15 | PASS |
| heracles tests | 10 | 10 | PASS |
| Python tests | 108 | **115** | PASS |
| **Total** | **184** | **194** | **0 failed, 0 skipped** |

Environment: macOS arm64, Node 24.19.0, npm 11.17.0, Python 3.14.4. `NODE_ENV=production` is set in this
shell — the reason every npm invocation in this work passed `--include=dev`.

## Residual risks

1. **D-3 — `guardScope` still has zero call sites.** The TypeScript capability model remains unenforced;
   the only real enforcement is Python-side `ToolContext.allowed_tools` (Atlas: `read`, `list_dir`).
   Minimal wiring sketch: unify the action vocabulary to the Python tool names, derive each Titan's
   allowlist via `guardScope` inside `buildTitanInvocation` → `OTHRYS_ALLOWED_TOOLS`, have Python default
   from that env (fail-closed), and optionally gate `runVerifications` on `guardScope(mode, 'bash')`.
   Adjacent gap: `atlas/src/atlas/verifier.py` runs boulder-defined commands via `shell=True`.
2. **D-8 — dead surface intact.** `FilePlanStore`, `ShellTool`, `FileTool`, production `ModeEngine`,
   `matchRoutingRule`, `adapterType: 'llm'`, `VerifyOptions.commands`, `TitanInput.session` are all dead;
   `ModeEngine` and `matchRoutingRule` are pinned by `engine/tests/engine.test.ts` and the archived
   validation harnesses, so they need re-pointing before removal. `VerifyOptions.commands` is a
   silently-ignored field — wire it or remove it.
3. **D-9 — engine config fields remain inert** (`defaultModel`, `thinkingBudget`, `maxTokens`, `timeout`,
   `pythonVenvs`). The envelope (`engineContext.ts`) and Python `context.py` already support budget/model
   forwarding; the blocker is a precedence decision (Atlas declares `maxTokens: 16_000`, which would
   change model-visible output).
4. **R4 — no credentialed end-to-end run.** Model-visible behaviour remains unverified; the probes used
   the missing-API-key path deliberately.
5. **R2 — accepted:** the CLI requires a built `dist/` and exits 1 with the build command otherwise;
   `setup.sh` and both gates build it.
6. **Unpushed commits** — this closure adds commits on top of the three inherited unpushed ones; nothing
   was pushed, fetched, or published.
7. **The machine-level `NODE_ENV=production`** remains; the new AGENTS law is the mitigation. A bare
   `npm install` in a TypeScript package will still omit dev dependencies by design of that setting.

## Not remediated (still open)

D-3 `guardScope` zero call sites · D-8 dead surface · D-9 inert engine config — each sketched in
*Residual risks*.

## Status of this report

- **Verified by execution:** the lockfile diff, `npm ci --dry-run` and the clean-room install; the
  build-contract test with its negative control; the heracles pre/post import; the D-4 pre/post probes
  on both layers plus the five new CLI tests; the eleven targeted tests run before and after the fixes;
  both repository gates; the `.gitignore` match checks.
- **Not done / out of scope:** D-3/D-8/D-9; credentialed runs; anything outside macOS/Linux.

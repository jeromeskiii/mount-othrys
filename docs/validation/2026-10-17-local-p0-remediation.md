# Local P0 Remediation — October 17, 2026

## Scope

Two P0 findings from the independent local evaluation, and nothing else:

| ID | Finding | Severity |
|---|---|---|
| **P0-1** | `bin/mount-othrys` launched the engine through a transpiler no manifest declares and the repository does not vendor, so the CLI worked only where that transpiler happened to be installed | High |
| **P0-2** | The local gate never ran `npm run build`, so a build break — or a `dist/` that had drifted from `src/` — went unnoticed locally | High |

**Out of scope, deliberately untouched:** D-2 (`heracles/dist` not loadable), D-3 (`guardScope`
unenforced), D-4 (raw traceback on the Python failure path), D-5 to D-9 (docs, gitignore, dead
code), and every file in the pre-existing working tree. See *Not remediated* below.

Nothing was pushed, fetched, or published; the remote was not contacted.

## P0-1 — the CLI depended on an undeclared transpiler

### Root cause

`bin/mount-othrys` invoked the engine as `exec npx tsx src/cli.ts "$@"`. `tsx` appears in no
`package.json` and in no `node_modules` in this repository — `npm ls tsx` reports an empty tree — and
nothing vendors it. The command resolved only from a machine-local npx cache
(`~/.npm/_npx/17e7e13df003209e`, dated 2026-10-16, i.e. predating the evaluation). On a machine
without that cache, the primary CLI entry point needs the npm registry, and offline it fails
outright.

This was measured, not inferred — see `09-wrapper-offline.log.txt`: with an empty npm cache and
`npm_config_offline=true`, the pre-fix wrapper exits 1 with
`npm error code ENOTCACHED … request to https://registry.npmjs.org/tsx failed`.

### Correction

`bin/mount-othrys` now `exec`s the entry point `engine/package.json` already declares as its bin —
`dist/cli.js` — and fails with the build command if that file is absent:

```bash
if [ ! -f "$engine_cli" ]; then
    echo "Error: TypeScript engine is not built ($engine_cli missing)."
    echo "Build it with: (cd \"$ENGINE_DIR\" && npm run build)"
    echo "Or run the full setup: bash \"$MOUNT_OTHRYS_ROOT/setup.sh\""
    exit 1
fi
cd "$ENGINE_DIR"
OTHRYS_INVOKED_FROM="$invoked_from" exec node "$engine_cli" "$@"
```

### Deviation from the originally proposed correction

The evaluation proposed *declaring* `tsx` as a dependency. That was investigated and **rejected on
evidence**, not preference:

- `npm install --save-dev tsx --dry-run` in `engine/` planned to **remove 54 packages**, including
  `vitest`, `vite`, `typescript` and `@types/node` — the exact tools the local gate depends on.
  Installing would have risked breaking the gate it was meant to strengthen.
- The cause is a pre-existing lockfile/manifest disagreement: `engine/package-lock.json` declares
  `"@core/exec-core": "file:../../governed-runtime/packages/exec-core"` at its root while
  `engine/package.json` declares no such dependency. That path is outside the repository, so npm
  re-plans the whole tree — and `npm ci` would fail on any machine lacking it.
- The install would also have required network access.

Running the built entry point removes the undeclared dependency from the critical path instead of
adding a new one, needs no install, and keeps the CLI fully offline. It is also self-consistent: the
engine already declares `dist/cli.js` as its `bin`.

### Verification

| Check | Command | Result |
|---|---|---|
| Offline, pre-fix wrapper | empty cache + `npm_config_offline=true`, `bin/before route "plan this feature"` | **exit 1**, `ENOTCACHED` against registry.npmjs.org |
| Offline, remediated wrapper | same conditions, `bin/after route "plan this feature"` | **exit 0**, `→ coeus (planner)` |
| Regression test | `npx vitest run tests/cliWrapperPackaging.test.ts` | **3 passed** |
| Negative control | same assertions applied to `git show HEAD:bin/mount-othrys` | pre-fix executable lines contain `npx` **true** / match `tsx` **true**; post-fix **false** / **false** |
| Behaviour preserved | `route`, `titan --list`, `config`, `run --titan`, `route --json`, `status`, `coeus --help` | all unchanged (`ask --titan zeus` still exit 2, unknown command still exit 1) |

The new test lives in `engine/tests/cliWrapperPackaging.test.ts` and asserts that no *executable*
line of the wrapper shells out to the undeclared transpiler, that the wrapper points at the engine's
declared bin, and — behaviourally, in a temp sandbox — that an unbuilt engine exits non-zero naming
`npm run build`. Comment lines are excluded so the test constrains behaviour rather than prose.

## P0-2 — the local gate never built

### Root cause

`check-all.sh` ran typechecks, tests and strict mypy, but never `npm run build`; `make check`
resolved to `typecheck test`. CI's TypeScript job *did* run `npm run build`, so with CI out of the
picture nothing local exercised the build. That matters beyond compilation: two archived harnesses
(`verify-context-e2e.mjs`, `verify-routing-cross-language.py`) import `engine/dist/index.js`, so
they could pass while validating a `dist/` older than `src/`.

### Correction

- `check-all.sh` gained a first step, `[1/6] TypeScript Builds...`, building all three TypeScript
  packages, and asserts `engine/dist/cli.js` exists afterwards — the wrapper now depends on it. It
  also documents why the step exists and reports builds as covered in its closing banner.
- `Makefile`: `check: build typecheck test`, so the two gates stay equivalent.

### Verification

| Check | Command | Result |
|---|---|---|
| Full gate | `./check-all.sh` | **exit 0**, 8.87 s, six steps, builds run first (`07-check-all.build-gate.log.txt`) |
| Make target | `make check` | **exit 0**, 8.15 s, runs `npm run build` for engine, themis, heracles (`08-make-check.build-gate.log.txt`) |
| Build step is load-bearing (negative control) | isolated copy of `engine/src` + `tsconfig.json`, clean vs. injected `TS2322` | clean `tsc` **exit 0**; with error `tsc` **exit 2** and `npm run build` **exit 1** |

Because `check-all.sh` runs under `set -euo pipefail` and step 1 invokes the build unguarded, a
build break now aborts the gate. It could not have before: the pre-change script contains no build
command at all.

## Full repository validation

`./check-all.sh`, exit 0 — `07-check-all.build-gate.log.txt`:

| Suite | Before | After | Result |
|---|---|---|---|
| TypeScript builds (engine, themis, heracles) | not run | run | PASS |
| TypeScript typecheck (3 packages) | run | run | PASS |
| mypy aggregate | 54 files | 54 files | PASS |
| mypy per-package strict (atlas 11, coeus 7, iapetus 8, talos 11, kronos 9) | PASS | PASS | PASS |
| engine tests | 48 | **51** | PASS |
| themis tests | 15 | 15 | PASS |
| heracles tests | 10 | 10 | PASS |
| Python tests | 108 | 108 | PASS |
| **Total** | **181** | **184** | **0 failed, 0 skipped** |

## Residual risks

1. **The lockfile/manifest disagreement is unresolved** (P0-1 root cause #2). `npm ci` in `engine/`
   would reach for `../../governed-runtime/packages/exec-core`, which is outside the repository.
   Nothing in this change set depends on that being fixed, but any future `npm install` in `engine/`
   should be treated as hazardous until it is.
2. **The CLI now requires a built `dist/`.** If `dist/` is removed, the wrapper exits 1 with the
   build command rather than running from source. `setup.sh` already builds the engine, and the gate
   builds on every run.
3. **A build failure is caught only by the gates, not by tests** — no unit test invokes
   `npm run build` end to end; the detection is the gate plus the negative control above.
4. **No credentialed end-to-end run** was performed; model-visible behaviour remains unverified.
5. **The verified work is uncommitted until the accompanying commit lands**, and the repository has
   never had a green pipeline on this revision (CI is being retired in favour of the local gate).

## Not remediated (out of scope, still open)

D-2 `heracles/dist` is not loadable by Node ESM (extension-less specifier) · D-3 `guardScope` still
has zero call sites, so the TypeScript-side capability model is unenforced · D-4 the Python failure
path still prints a raw traceback on stdout · D-5 README still advertises a non-existent
`Coordinator` Titan · D-6 `.sisyphus/`, `.architect/` and `Icon\r` remain untracked noise · D-7
Atlas `objective` over-captures phase bodies · D-8 dead surface (`FilePlanStore`, `ShellTool`,
`FileTool`, production `ModeEngine`, `matchRoutingRule`, `adapterType: 'llm'`,
`VerifyOptions.commands`, `TitanInput.session`) · D-9 engine config fields are inert.

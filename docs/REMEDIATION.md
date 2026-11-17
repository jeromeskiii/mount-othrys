# Remediation & Validation Report — Medium-Severity Findings MF-1, MF-2

- **Repository:** `jeromeskiii/mount-othrys`
- **Branch:** `fix/mount-othrys-medium-findings`
- **Source review:** *Project Harness Evaluation & Trial Run v2.0* of this repository (score 50/100, verdict ADAPT)
- **Scope of this remediation:** the two Medium-severity findings only.
- **Historical scope note:** the P0/P1 items listed here were the state of the repository when this
  report was written. Their current status is summarized in [Remaining risks](#remaining-risks);
  several were subsequently fixed.

Two findings were remediated. Nothing else was changed except the README sections they
made inaccurate.

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| **MF-1** | Medium | The engine's routed context was discarded before reaching any worker | **Fixed** |
| **MF-2** | Medium | Three routing tables disagreed and precedence was order-dependent | **Fixed** |

**Result:** 169 tests pass (was 105); `mypy` clean across 54 files; `tsc --noEmit` clean for
all three TypeScript packages. Both fixes are verified end-to-end, not just unit-tested.

---

## MF-1 — Rendered context is dropped before it reaches a worker

- **Severity / priority:** Medium / P1
- **Observed behaviour:** `WorkflowRunner` assembled
  `{ systemPrompt, mode, phase }` into `TitanInput.context`
  (`engine/src/workflow/runner.ts`), and `spawnPythonTitan` discarded it. The bridge carried a
  comment documenting the discard: *"Engine context (systemPrompt/mode/phase) is not accepted by
  any Titan CLI; each Titan ships its own system prompt, so it is not forwarded."* The two
  native adapters likewise ignored `input.context` and used their own hard-coded prompts.
- **Impact:** the engine's per-Titan mode identity never took effect for Python workers, so
  prompt engineering lived in **two** places (`engine/src/modes/*.ts` and each Titan's
  `prompts.py`) that could — and did — drift. Anything the engine learned about the routed mode
  was silently discarded at the process boundary.
- **Root cause (confirmed):** `runner.ts` builds the context; the bridge accepts `TitanInput` and
  reads only `prompt`/`workdir`, so the context field was dead payload. Forwarding it as command
  line arguments was not possible: every Titan defines `--json`/`--model` on its *main* argparse
  parser and subparsers reject undeclared options, so per-subcommand flags would have required
  editing all five CLIs; a multi-kilobyte system prompt also does not belong in the process table.
- **Fix applied:**
  - `othrys/src/othrys/context.py` *(new)* — `EngineContext` plus `load_context()`/`parse_context()`
    reading a single JSON environment variable `OTHRYS_CONTEXT`. Malformed or absent input yields
    an empty context rather than an exception, so a worker can never fail to start because of it.
  - `othrys/src/othrys/llm.py` — `BaseLLM.__init__` applies the envelope to its `LLMConfig`, and
    `_system_block` composes the engine directive ahead of the worker's own prompt. `BaseLLM` is
    the single funnel every Python Titan shares, so all five inherit the behaviour with no
    per-Titan wiring.
  - `engine/src/adapters/engineContext.ts` *(new)* — `buildEngineContext`/`serializeEngineContext`
    and `resolveSystemPrompt`, mirroring the Python composition rule.
  - `engine/src/adapters/python-bridge.ts` — the spawn prologue was extracted into a pure
    `buildTitanInvocation()` (so the argv/environment contract is testable without launching a
    process) and now sets `OTHRYS_CONTEXT`.
  - `engine/src/adapters/{themis,heracles}-adapter.ts` — honour the routed directive, and gained an
    optional injected `LLMProvider` so the request shape is assertable without network access.
- **Composition rule (deliberate):** the engine directive is **prepended**, not substituted — the
  worker's substantive persona prompt is preserved. Both languages implement the same rule with
  the same separator constant; it is asserted on both sides.
- **Regression risk:** a standalone CLI invocation has no envelope and is completely unaffected
  (asserted). Routed workers receive their per-Titan budgets, with explicit persisted engine
  settings overriding them. Atlas's declared `maxTokens: 16000` therefore remains its default.
- **Tests:** `engine/tests/contextPropagation.test.ts` (13) — includes a real child-process test
  proving the envelope arrives in a spawned process's environment;
  `othrys/tests/test_context.py` (10).
- **Acceptance criteria met:** the routed directive reaches the worker; the worker prompt survives;
  the prompt stays out of `argv`; absent/malformed envelopes change nothing.

---

## MF-2 — Three routing tables disagreed; precedence was order-dependent

- **Severity / priority:** Medium / P1
- **Observed behaviour:** routing was defined in **three** independent places that had drifted:
  `engine/src/router.ts` (the request boundary), `kronos/src/kronos/router.py` (`ROUTING_RULES`),
  and `talos/src/talos/titan_router.py` (its own keyword lists). The engine picked the *first*
  matching trigger in registry insertion order, so a generic trigger permanently shadowed a more
  specific one. Measured against the documented table in `README.md`:
  - `"Implement this complex work"` → documented **Iapetus**, actually routed to **Talos**.
  - `"Complex multi-disciplinary"` → documented **Coordinator**, actually routed to **Talos**.
- **Impact:** the documented routing contract was wrong in two of eight rows, and routing outcomes
  depended on the order of keys in a TypeScript object literal — a refactor that reordered the
  registry would silently change behaviour. Because the three tables disagreed, the engine,
  Kronos and Talos could each pick a different Titan for the same request.
- **Root cause (confirmed):** duplication with no shared source. Each layer had been written
  independently; the engine's `first match wins` scan gave no way to express specificity.
- **Fix applied — one canonical table:**
  - `othrys/src/othrys/routing.table.json` *(new)* — the single authority: ordered, weighted
    intent entries with regex patterns plus a shared golden `examples` corpus. It lives inside the
    `othrys` Python package, which is the one shared artifact both languages already install, so
    the wheel carries it automatically and an installed Titan cannot drift from the engine.
  - `othrys/src/othrys/routing.py` *(new)* — `load_table()`, `match_rule()`, `canonical_titan()`
    implementing the documented precedence.
  - `engine/src/routing/table.ts` *(new)* — reads and `zod`-validates the same table at runtime
    (it sits outside the engine's `rootDir`, so it is read rather than imported), exposing
    `matchRoutingRule()`, `routingTitans()` and `routingExamples()`.
  - `engine/src/modes/registry.ts` — builds each `TitanConfig`'s `triggers`, `keywords` and new
    `routingPriority` **from** the table; `EngineError`s loudly if a registered Titan has no entry.
  - `engine/src/router.ts` — selects by descending `routingPriority` (stable sort keeps registry
    order for ties) instead of declaration order.
  - `engine/src/modes/*.ts` (7 files) — the per-mode `triggers`/`keywords` literals were **deleted**
    and the type narrowed to a new `TitanModeSpec`, so the duplication cannot return.
  - `kronos/src/kronos/router.py` — `ROUTING_RULES` deleted; routing defers to `match_rule()` and
    maps the canonical Titan into Kronos's registry (`kronos` → its `coordinator` role).
  - `talos/src/talos/titan_router.py` — its keyword lists deleted; delegates to `match_rule()` and
    maps the resolved Titan into Talos's actions via a new `DELEGATIONS` table.
- **Precedence (documented in the README and in the table itself):** every matching entry scores its
  own `weight`; highest weight wins; ties resolve to the earliest table entry; nothing matched falls
  through to the caller's default (Talos). Weights make specificity explicit — Talos's generic
  `/implement/` is weight 10, Iapetus's "implement this complex work" is weight 60.
- **Behaviour deltas (intended and documented):** the two README rows above now route as
  documented. The previously unreachable intents Talos and Kronos implemented privately
  (`boulder`, `orchestrate`, `decompose`, `multi-disciplinary`, `deep analyse`, `thorough
  analysis`, …) are now in the shared table, so the engine reaches them too. Every pre-existing
  routing test still passes unchanged, and the README table is now machine-checked.
- **Regression risk:** low but real — a table edit changes runtime routing. Mitigated by
  (a) `zod` validation on load, (b) the engine failing fast if a Titan is missing from the table,
  and (c) `engine/tests/routingTable.test.ts` parsing the routing table **out of `README.md`** and
  failing if documentation and implementation disagree.
- **Tests:** `engine/tests/routingTable.test.ts` (9), `othrys/tests/test_routing.py` (15),
  `kronos/tests/test_kronos_routing_conformance.py` (4),
  `talos/tests/test_talos_routing_conformance.py` (4).
- **Acceptance criteria met:** exactly one table defines routing; both languages score the same
  golden corpus identically; a specific intent outranks a generic one; ties are deterministic;
  the README table is enforced by test.

---

## Validation results

Environment: macOS 27.0.1 (arm64), Python 3.14.4, Node v24.14.1, npm 11.11.0, mypy 1.20.2, pytest 9.1.1.

| Validation | Command | Result |
|---|---|---|
| Project gate | `make check` | **PASS** (exit 0) |
| TypeScript typecheck | `npx tsc --noEmit` — engine, themis, heracles | **PASS** |
| Python typecheck | `mypy othrys/src atlas/src coeus/src iapetus/src talos/src kronos/src` | **PASS** — "no issues found in 54 source files" |
| TypeScript tests | `npm test -- --run` — engine, themis, heracles | **PASS** — 38 + 15 + 10 = **63** |
| Python tests | `pytest -q othrys/tests atlas/tests coeus/tests iapetus/tests talos/tests kronos/tests` | **PASS** — **106** |
| **Total** | | **169 passed, 0 failed, 0 skipped** (105 before this change) |

### Independent cross-language verification

`route` through the built engine CLI and `canonical_titan()` through Python were run over all 23
golden corpus entries:

```
MF-2 corpus mismatches: 0        (23/23 identical in both languages)
Implement this complex work -> titan: iapetus | reason: Trigger match: /implement[^.]*complex/i → iapetus
args            : ["-m","iapetus","--json","analyze","what can break"]
argv carries prompt? false
OTHRYS_CONTEXT  : {"mode":"iapetus","phase":"execute","systemPrompt":"You are Iapetus of Mount Othrys: …"}
system prompt   : 'ENGINE DIRECTIVE\n\n---\n\nWORKER PROMPT'   (envelope present)
system prompt   : 'WORKER PROMPT'                               (no envelope — unchanged)
```

### CI assessment (python-titans matrix red — pre-existing)

Observed on PR #1 (run `38678418351`, head `a3272b1`):

| Job | Observed | Cause |
|---|---|---|
| `TypeScript (engine)` | **success** | — |
| `TypeScript (themis)` | **success** | — |
| `TypeScript (heracles)` | **success** | — |
| `Python (othrys core)` | **success** | includes the two new MF-1/MF-2 modules |
| `Python Titans (atlas)` | failure | `mypy: command not found` (exit 127) |
| `Python Titans (coeus)` | failure | `mypy: command not found` (exit 127) |
| `Python Titans (iapetus)` | failure | strict-mypy errors in `cli.py` |
| `Python Titans (talos)` | failure | strict-mypy errors in `cli.py` |
| `Python Titans (kronos)` | failure | strict-mypy errors in `cli.py`, `config.py` |

Both classes of failure predate this change and are **unrelated** to it:

1. **`atlas` and `coeus` never install mypy.** The workflow's install step is
   `pip install -e ".[dev]" || (pip install -e . && pip install mypy pytest)`. `atlas` declares no
   `[project.optional-dependencies]` at all, and `coeus`'s `dev` extra is `["pytest>=8.0"]`. In both
   cases pip exits 0, the `||` fallback never runs, and the next step is
   `/…/temp/…sh: line 1: mypy: command not found` → exit 127.
2. **`iapetus`, `talos` and `kronos` run strict mypy over unannotated files.** Each
   `pyproject.toml` sets `[tool.mypy] strict = true` and CI runs `mypy src` from the package
   directory. `cli.py` (untyped argparse handlers) and `kronos/storage.py`, `kronos/config.py`
   fail under strict mode.

Neither class is touched by this remediation. Evidence, in addition to the file lists above:

| Package | Strict-mypy errors at `a265e41` (baseline worktree) | Errors after MF-1/MF-2 | Delta |
|---|---|---|---|
| `kronos` | 7 in 2 files | 7 in 2 files | **0** |
| `talos` | 11 in 3 files | 11 in 3 files | **0** |
| `iapetus` | 11 in 2 files | 11 in 2 files | **0** |

Neither `kronos/src/kronos/router.py` nor `talos/src/talos/titan_router.py` — the only files this
remediation edited in those packages — appears in either run's error output. `atlas`, `coeus` and
their manifests are untouched by this change.

`main` is not protected, so no check is *required* to merge. The `python-titans` matrix has been red
since before this branch: `main`'s only CI run (`25420395652`, 2026-05-06) failed **all six** of its
jobs, including the TypeScript engine — consistent with `main` at `add1070` being unable to build at
all (see the baseline commit). Measured against that starting state this branch moves four jobs from
red to green (three TypeScript packages plus `python-othrys`) and changes nothing about the five
Python-Titan jobs, whose failures are rooted in their own manifests and unannotated CLIs.

---

## Remaining risks

The following items were closed after the original report was written: Python-Titan CI failures,
declarative tool permissions, automatic verification without `--verify`, the unloadable Heracles
artifact, persisted engine settings and budgets, the undeclared `npx tsx` dependency, floating
mypy versions, missing engine package contents, command-policy parity coverage, and Atlas's
fail-open verification paths. The live OpenAI Heracles smoke test also completed successfully in
a disposable workdir. The runtime-critical sandbox runner and parity fixtures are now tracked and
included in the remediation change rather than remaining untracked working-tree files. Target
verification scratch space is also isolated in a system temporary directory and removed after each
check, so it cannot pollute the target repository's Git file list.

1. **Electron/Tauri `contextIsolation` remains an upstream integration risk.** It is outside this
   repository's engine and Python worker path and still needs review in the host application.
2. **The baseline commit `a265e41` removed a prior process-sandbox layer.** The replacement now
   routes verification, Talos, and Kronos child processes through the macOS Seatbelt runner, and
   worker tools enforce Titan-specific writable roots. The profile still permits general host reads;
   common credential stores are explicitly denied, and further workdir-only read hardening remains
   desirable.
3. **Explicit `--verify` runs target-project scripts inside the sandbox.** This is opt-in and network-
   isolated, but the scripts are still arbitrary code supplied by the target project and should only
   run in a trusted workdir.
4. **Run recovery is local and single-process.** The journal now supports inspection, bounded replay,
   cleanup, cancellation, and restart reconciliation, but it has no distributed lock or heartbeat;
   concurrent CLI processes using one workdir require operational coordination.
5. **The JavaScript routing-table sync script is executed by tests but is not statically typed.**
6. **No real-model end-to-end result is part of the local gate.** Provider-backed execution requires
   credentials and remains an operational verification step outside the deterministic test suite.
7. **No performance baseline is maintained.** Throughput, concurrency, latency, and resource targets
   remain deployment-specific and are not established by `check-all.sh`.
8. **Abrupt verifier termination can leave an external temporary directory behind.** Normal completion,
    failure, and timeout paths remove the directory; operating-system temporary-file cleanup remains the
    fallback after a process kill.
9. **Verification evidence now distinguishes unavailable tooling from target failure.** Checks report
    `passed`, `failed`, `blocked`, or `skipped`; `blocked` remains unsuccessful, while `skipped` is
    limited to an explicit providerless dry run. Audit write failures emit `audit:error` without
    replacing the workflow result, and default Python compilation covers every eligible source file.

The current local validation also runs the command-policy parity gate (26 cases) in
`check-all.sh`, in `make check` and in CI. The routing parity gate is likewise run by all three.
Atlas now returns `FAIL` for failed checks and `INCONCLUSIVE` when no verification evidence
exists; this behavior is covered by regression tests.

---

## Release operations

- **Branch:** `fix/mount-othrys-medium-findings` — two commits: the baseline drop (`a265e41`), then
  the MF-1/MF-2 remediation.
- **Not committed:** `.architect/` and `.sisyphus/` (agent runtime state) and `Icon\r` (OS junk).
- **Adding a new routing intent:** edit `othrys/src/othrys/routing.table.json` only — add an entry
  (or a pattern to an existing one), add an `examples` row, and both test suites pick it up.
- **Adding a new Titan:** add its `TitanModeSpec` to `engine/src/modes/`, register it in `MODE_SPECS`,
  and add a table entry. The engine refuses to start if the two disagree.
- **Reproducing this validation:** `make check` from the repository root.

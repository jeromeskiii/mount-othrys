# Mount Othrys: Agent Notes

Unified Titan router. The TypeScript engine classifies incoming requests and dispatches them to a Titan (Python workers or TypeScript adapters).

## Setup (run from this repo)

```bash
cd /path/to/mount-othrys
npm run setup
```

The equivalent direct command is `bash setup.sh`.

`setup.sh` installs `othrys` (shared Python library), builds `engine/`, creates a `.venv` in each Python Titan (`atlas`, `coeus`, `iapetus`, `talos`, `kronos`), and runs `npm install` for `themis` and `heracles`.

System requirements: macOS, Node 22+, and Python 3.11+. Python Titan workers, their tool subprocesses, and target verification use macOS Seatbelt or Linux bubblewrap (`bwrap`); if the platform sandbox is unavailable, those operations fail closed. Providers require worker network access, and filesystem reads exceed the writable roots. `OTHRYS_WORKER_NETWORK=deny` runs a worker without network access. The script returns to the repository root after setting up each Titan. Setup installs local packages (`atlas`, `othrys`) from this checkout with `--no-deps` so pip avoids the unrelated PyPI `atlas` package. `npm install` passes `--no-audit` to avoid registry stalls.

## How agents invoke it

CLI: `bin/mount-othrys`, a shell wrapper around the built `engine/dist/cli.js`. Run `bash setup.sh` (or `cd engine && npm run build`) first so `dist/` exists.

```bash
./bin/mount-othrys help
./bin/mount-othrys status
./bin/mount-othrys titan --list
./bin/mount-othrys route "plan this feature"
./bin/mount-othrys ask "fix the auth bug" --workdir <project>
./bin/mount-othrys ask --verify "fix the auth bug" --workdir <project>
./bin/mount-othrys ask --titan themis "review this design"
```

Python workers (after venv exists):

```bash
./bin/mount-othrys coeus --help
./bin/mount-othrys atlas --help
./bin/mount-othrys iapetus --help
./bin/mount-othrys talos --help
./bin/mount-othrys kronos --help
```

Routing destinations: plan maps to Coeus, architecture consult maps to Themis, todo list maps to Atlas, deep implement maps to Iapetus, default task maps to Talos, ultrawork maps to Heracles, and unclear maps to Kronos.

## Env

- `OPENAI_API_KEY`: routed Python Titans (the default engine provider)
- `OTHRYS_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`: optional legacy Python mode
- `OTHRYS_PROVIDER=humanizer` with local `llama-server`: offline text completion mode
- `OTHRYS_PROVIDER=martllm` with `MARTLLM_API_KEY` and `OTHRYS_MARTLLM_MODEL=<vendor/model>`: opt-in MartLLM for a single CLI invocation
- Engine default model: `gpt-4o-mini` (`engine/src/config.ts`)

Never commit keys. Never log tokens.

## Tests

```bash
npm run selfcheck
npm run smoke
npm run trials
# Full local gate:
bash check-all.sh
# per Titan, with its venv:
#   .venv/bin/python -m pytest
```

## Laws

- Engine routes; Titans execute. Do not import Titan internals into `engine/src/cli.ts`.
- Python Titans depend on the `othrys` package. Install `othrys` first (`setup.sh` handles this).
- Directory names use lowercase (`coeus/`, not `Coeus/`).
- `ask` and `--execute` require the Titan venv at `<titan>/.venv/bin/python`.
- The engine runs target-project build, test, and lint scripts only when the caller supplies `--verify`.
- npm installs in the TypeScript packages pass `--include=dev`: this environment sets `NODE_ENV=production`, which npm maps to `omit=dev`, stripping `typescript` and `vitest` without that flag.

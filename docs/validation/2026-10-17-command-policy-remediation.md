# Command Execution Policy Remediation, October 17, 2026

## Scope

Approved finding F-1: model-issued commands reached `bash -c` in the shared
worker tool and plan-derived Atlas verification commands reached `shell=True`.
Both execution paths accepted shell syntax and could escape the project working
directory.

## Correction

- Added `othrys.command_policy.parse_command()`, which parses a command into an
  argv tuple and fails closed for shell syntax, path escape attempts,
  unapproved executables, unsafe Git operations, and unapproved npm, make, and
  Python forms.
- Changed `othrys.tools._run_bash()` to execute only the validated argv.
- Changed `atlas.verifier.run_verifications()` to reject invalid verification
  commands and execute validated argv without a shell.
- Added `othrys.sandbox.run_isolated()`, which runs approved argv through macOS
  Seatbelt, denies network access, and limits writes to the project workdir and
  `/dev`; it refuses to run when Seatbelt is unavailable.
- Updated the tool description so agents receive the restricted contract.

## Verification

| Check | Command | Result |
|---|---|---|
| Targeted regression tests | `atlas/.venv/bin/python -m pytest -q othrys/tests/test_othrys.py atlas/tests/test_boulder.py` | PASS, 18 tests |
| Targeted type check | `PYTHONPATH=othrys/src:atlas/src python3 -m mypy othrys/src/othrys/command_policy.py othrys/src/othrys/tools.py atlas/src/atlas/verifier.py` | PASS |
| Shared dispatcher smoke | Python driver using `make_dispatcher()` | PASS: chained command refused; `python3 --version` allowed |
| Atlas verifier smoke | Python driver using `run_verifications()` | PASS: `python3 --version` allowed |
| Seatbelt integration | macOS tests for workdir-only writes and denied network connection | PASS |
| Repository gate | `./check-all.sh` | PASS: 79 TypeScript tests, 122 Python tests, builds and type checks clean |

The original unsafe behavior is covered by regressions for shell chaining,
working-directory traversal, and Python `-c`; the Atlas test proves its
verification command is refused without creating the chained `touch` target.

## Residual Risk

Approved validation commands, such as `npm test` and `pytest`, still run
project-defined code. Seatbelt is available on this macOS host only; other
platforms fail closed until a supported OS isolation backend is implemented.
The sandbox denies network access and host writes, but intentionally permits
host reads required by language runtimes and installed tools.

## Repository Scope

This remediation changes only the command-policy implementation, its two call
sites, focused tests, and this evidence record. No dependency, remote, or
configuration change was made.

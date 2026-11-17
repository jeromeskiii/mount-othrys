#!/usr/bin/env bash
if [ -z "${BASH_VERSION:-}" ]; then
  exec bash "$0" "$@"
fi
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CASES="$ROOT_DIR/scripts/command-policy-cases.json"
export POLICY_CASES="$CASES"
export POLICY_ROOT="$ROOT_DIR"
python_output="$(mktemp)"
typescript_output="$(mktemp)"
trap 'rm -f "$python_output" "$typescript_output"' EXIT

PYTHONPATH="$ROOT_DIR/othrys/src" python3 <<'PY' > "$python_output"
import json
import os
from othrys.command_policy import parse_command

with open(os.environ["POLICY_CASES"]) as handle:
    cases = json.load(handle)
for case in cases:
    actual = parse_command(case["command"]).argv is not None
    if actual != case["allowed"]:
        raise SystemExit(f"Python policy mismatch: {case['command']!r}: {actual} != {case['allowed']}")
    print(json.dumps(actual))
PY

node --input-type=module <<'NODE' > "$typescript_output"
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const cases = JSON.parse(readFileSync(process.env.POLICY_CASES, 'utf8'))
const { guardCommand } = await import(pathToFileURL(`${process.env.POLICY_ROOT}/engine/dist/workflow/tool-guard.js`).href)
for (const testCase of cases) {
  const actual = guardCommand(testCase.command).allowed
  if (actual !== testCase.allowed) {
    throw new Error(`TypeScript policy mismatch: ${testCase.command}: ${actual} != ${testCase.allowed}`)
  }
  console.log(JSON.stringify(actual))
}
NODE

cmp "$python_output" "$typescript_output"
# The case count is the number of cases, not the number of lines in the file.
case_count="$(python3 -c 'import json,os,sys; print(len(json.load(open(sys.argv[1]))))' "$CASES")"
echo "PASS: command policy parity (${case_count} cases)"

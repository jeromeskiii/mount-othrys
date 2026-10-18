#!/bin/sh
# Cross-language routing parity gate.
#
# `othrys/src/othrys/routing.py` and `engine/src/routing/table.ts` parse the same
# `routing.table.json` into two independent types. Nothing compared them, so a
# change could make Python and the engine disagree about which Titan handles a
# request without any build step noticing. This gate fails when they diverge.
#
# Requires: `engine/` built (so `dist/routing/table.js` exists) and a Python
# environment able to import `othrys`. Use ./check-all.sh to run the full suite.
set -eu

root=$(CDPATH= cd "$(dirname "$0")/.." && pwd -P)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/othrys-routing-parity.XXXXXX")
trap 'rm -rf "$scratch"' 0
trap 'exit 1' 1 2 3 15

if [ ! -f "$root/engine/dist/routing/table.js" ]; then
  echo 'FAIL: engine/dist is missing — run `cd engine && npm run build` first' >&2
  exit 1
fi

# Python half.
if [ -x "$root/atlas/.venv/bin/python" ]; then
  py="$root/atlas/.venv/bin/python"
elif [ -x "$root/coeus/.venv/bin/python" ]; then
  py="$root/coeus/.venv/bin/python"
else
  py=$(command -v python3 || true)
fi
[ -n "$py" ] || { echo 'FAIL: no python interpreter found' >&2; exit 1; }

PYTHONPATH="$root/othrys/src${PYTHONPATH:+:$PYTHONPATH}" \
  "$py" "$root/scripts/routing-parity.py" > "$scratch/python.json"

# TypeScript half.
node "$root/engine/scripts/routing-parity.mjs" "$scratch/typescript.json"

if ! diff -u "$scratch/python.json" "$scratch/typescript.json" > "$scratch/diff.txt"; then
  echo 'FAIL: the Python and TypeScript routing loaders disagree.' >&2
  echo '      othrys/src/othrys/routing.py and engine/src/routing/table.ts must' >&2
  echo '      resolve every entry and example identically.' >&2
  echo >&2
  cat "$scratch/diff.txt" >&2
  exit 1
fi

entries=$(grep -o '"id":' "$scratch/python.json" | wc -l | tr -d ' ')
decisions=$(grep -o '"message":' "$scratch/python.json" | wc -l | tr -d ' ')
printf 'PASS: routing loaders agree (%s entries, %s golden examples)\n' "$entries" "$decisions"
#!/usr/bin/env bash
# Stop-Slop verification gate for Mount Othrys.
#
# Audits agent system prompts and root documentation against the stop-slop
# rulebook (adverbs, passive constructions, em-dashes, negative listing,
# and dramatic fragmentation).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TARGETS=(
  "$ROOT_DIR/talos/src/talos/prompts.py"
  "$ROOT_DIR/atlas/src/atlas/prompts.py"
  "$ROOT_DIR/coeus/src/coeus/prompts.py"
  "$ROOT_DIR/iapetus/src/iapetus/prompts.py"
  "$ROOT_DIR/themis/src/index.ts"
  "$ROOT_DIR/heracles/src/heracles/index.ts"
  "$ROOT_DIR/README.md"
  "$ROOT_DIR/AGENTS.md"
  "$ROOT_DIR/.agents/skills/security-review/SKILL.md"
  "$ROOT_DIR/.agents/skills/performance-review/SKILL.md"
)

LINTER=""
if [ -n "${STOP_SLOP_LINT:-}" ] && [ -f "${STOP_SLOP_LINT}" ]; then
  LINTER="${STOP_SLOP_LINT}"
elif [ -f "$ROOT_DIR/../stop-slop/scripts/lint.py" ]; then
  LINTER="$ROOT_DIR/../stop-slop/scripts/lint.py"
elif [ -f "/Users/ohmskiii/Projects & Builds/stop-slop/scripts/lint.py" ]; then
  LINTER="/Users/ohmskiii/Projects & Builds/stop-slop/scripts/lint.py"
fi

not_run() {
  echo "NOT RUN: $1"
  exit 0
}

if [ -z "$LINTER" ]; then
  not_run 'stop-slop linter is not installed; set STOP_SLOP_LINT to scripts/lint.py to enable this gate'
fi

python3 "$LINTER" "${TARGETS[@]}"
echo "PASS: stop-slop audit passed (${#TARGETS[@]} target files, 0 violations)"

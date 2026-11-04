#!/usr/bin/env bash
# Security posture gate.
#
# Runs the Jarvis-05 scanner over this repository and fails on a HIGH secret
# finding or a posture check that could not assert anything. Jarvis-05 is a
# separate local project; when it is not installed the gate says so and
# exits zero rather than reporting a pass it did not earn.
#
# JARVIS_HOME points at a Jarvis-05 checkout. When it is set, it is the only
# place the gate looks, so a broken or absent install is reported as such
# instead of silently falling through to another copy.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"

jarvis_root() {
  if [ -n "${JARVIS_HOME:-}" ]; then
    printf '%s' "$JARVIS_HOME"
    return 0
  fi
  for candidate in \
    "$ROOT/../Jarvis-05" \
    "/Volumes/Vault 1/3uilds/Jarvis-05"; do
    if [ -d "$candidate/jarvis" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

not_run() {
  echo "NOT RUN: $1"
  exit 0
}

JARVIS=$(jarvis_root) || not_run 'Jarvis-05 is not installed; set JARVIS_HOME to enable this gate'
[ -d "$JARVIS/jarvis" ] || not_run "no Jarvis-05 package at $JARVIS"

if ! (cd "$JARVIS" && python3 -c 'import jarvis' >/dev/null 2>&1); then
  not_run "the Jarvis-05 package at $JARVIS is not importable"
fi

state=$(mktemp -d "${TMPDIR:-/tmp}/othrys-posture.XXXXXX")
trap 'rm -rf "$state"' 0

run_check() {
  local operation="$1"
  shift
  (cd "$JARVIS" && python3 -m jarvis \
    --root "$ROOT" \
    --state-dir "$state" \
    "$@" check "$operation")
}

# A posture check that could not assert anything is not a pass.
posture=$(run_check posture) || {
  echo "FAIL: the posture check did not complete" >&2
  printf '%s\n' "$posture" >&2
  exit 1
}
if ! printf '%s' "$posture" | grep -q '"evidence_status": "SUPPORTED"'; then
  echo "FAIL: the posture check could not support its outcome" >&2
  printf '%s\n' "$posture" >&2
  exit 1
fi

# Only a HIGH finding is actionable. Everything lower is a review signal.
secrets=$(run_check secrets --min-severity HIGH) || {
  echo "FAIL: the secret scan did not complete" >&2
  printf '%s\n' "$secrets" >&2
  exit 1
}
high=$(printf '%s' "$secrets" | python3 -c "
import json, sys
try:
    payload = json.load(sys.stdin)
except ValueError:
    print('unreadable')
    raise SystemExit(0)
print(len(payload.get('findings') or []))
")
if [ "$high" != "0" ]; then
  echo "FAIL: $high HIGH severity secret finding(s) in this repository" >&2
  printf '%s\n' "$secrets" >&2
  exit 1
fi

echo "PASS: security posture gate passed (no HIGH secret findings)"

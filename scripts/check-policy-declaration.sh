#!/usr/bin/env bash
# Declared-policy gate.
#
# `.suit/policy.yaml` declares the boundary this repository enforces. The
# engine enforces it in `engine/src/workflow/tool-guard.ts` and
# `engine/src/modes/registry.ts`. This gate compares the two and fails when
# they disagree, so the declaration cannot drift into a claim the engine does
# not honour.
#
# Requires: `engine/` built (so `engine/dist/` exists) and a Python able to
# read YAML. Use ./check-all.sh to run the full suite.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
DECLARATION="${OTHRYS_POLICY_DECLARATION:-$ROOT/.suit/policy.yaml}"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/othrys-policy.XXXXXX")
trap 'rm -rf "$scratch"' 0
trap 'exit 1' 1 2 3 15

if [ ! -f "$ROOT/engine/dist/workflow/tool-guard.js" ]; then
  echo 'FAIL: engine/dist is missing — run `cd engine && npm run build` first' >&2
  exit 1
fi

if [ ! -f "$DECLARATION" ]; then
  echo "FAIL: no declared policy at $DECLARATION" >&2
  exit 1
fi

python_bin=python3
if [ -x "$ROOT/iapetus/.venv/bin/python" ]; then
  python_bin="$ROOT/iapetus/.venv/bin/python"
fi

# The effective boundary, read from the built engine.
node "$ROOT/engine/scripts/policy-declaration.mjs" > "$scratch/effective.json"

# The declared boundary, read from the policy file.
"$python_bin" - "$DECLARATION" "$scratch/effective.json" "$ROOT" <<'PY' > "$scratch/declared.json"
import json
import os
from pathlib import Path
import subprocess
import sys

import yaml

declared_path, effective_path, installation_root = sys.argv[1:4]

with open(declared_path, encoding="utf-8") as handle:
    declared = yaml.safe_load(handle)
with open(effective_path, encoding="utf-8") as handle:
    effective = json.load(handle)

if not isinstance(declared, dict):
    raise SystemExit("the declared policy is not a mapping")

command = effective["commandPolicy"]
scopes = effective["titanScopes"]

checks = [
    ("allowed_executables", declared.get("allowed_executables"), command["allowedExecutables"]),
    ("read_only_git_commands", declared.get("read_only_git_commands"), command["readOnlyGitCommands"]),
    ("npm_scripts", declared.get("npm_scripts"), command["npmScripts"]),
    ("make_targets", declared.get("make_targets"), command["makeTargets"]),
    ("python_modules", declared.get("python_modules"), command["pythonModules"]),
    ("cargo_commands", declared.get("cargo_commands"), command["cargoCommands"]),
    ("refused_option_names", declared.get("refused_option_names"), command["refusedOptionNames"]),
    ("uv_run_programs", declared.get("uv_run_programs"), command["uvRunPrograms"]),
    ("blocked_path_prefixes", declared.get("blocked_path_prefixes"), command["blockedPathPrefixes"]),
    ("blocked_command_patterns", declared.get("blocked_command_patterns"), command["blockedCommands"]),
]

declared_scopes = declared.get("titan_writable_paths") or {}
declared_tools = declared.get("titan_python_tools") or {}
declared_blocked = declared.get("titan_tool_blocked") or {}
declared_autonomy = declared.get("titan_autonomy_ceiling")
autonomy_reasons = declared.get("titan_autonomy_change_reason")

for titan, scope in scopes.items():
    checks.append((f"titan_writable_paths.{titan}", declared_scopes.get(titan), scope["writablePaths"]))
    checks.append((f"titan_python_tools.{titan}", declared_tools.get(titan), scope["pythonTools"]))
    checks.append((f"titan_tool_blocked.{titan}", declared_blocked.get(titan), scope["toolBlocked"]))

drift = []
effective_autonomy = effective["titanAutonomyCeilings"]
if not isinstance(declared_autonomy, dict):
    drift.append("titan_autonomy_ceiling: not declared as a mapping")
else:
    if set(declared_autonomy) != set(effective_autonomy):
        drift.append("titan_autonomy_ceiling: Titan names differ from the enforced registry")
    for titan, ceiling in effective_autonomy.items():
        if declared_autonomy.get(titan) != ceiling:
            drift.append(
                f"titan_autonomy_ceiling.{titan}: "
                f"declared {declared_autonomy.get(titan)!r}, enforced {ceiling!r}"
            )
if not isinstance(autonomy_reasons, dict) or set(autonomy_reasons) != set(effective_autonomy):
    drift.append("titan_autonomy_change_reason: each Titan needs a reason")
else:
    for titan, reason in autonomy_reasons.items():
        if not isinstance(reason, str) or not reason.strip():
            drift.append(f"titan_autonomy_change_reason.{titan}: missing reason")

# A higher ceiling needs new rationale and a reviewed evidence report. Compare
# with the committed installation policy, not a target project's policy file.
repo_root = Path(installation_root).resolve()
previous = subprocess.run(
    ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
     "show", "HEAD:.suit/policy.yaml"],
    cwd=repo_root, capture_output=True, text=True,
    env={**os.environ, "GIT_PAGER": "cat"},
    check=False,
)
if previous.returncode == 0:
    old_policy = yaml.safe_load(previous.stdout)
    old_ceilings = old_policy.get("titan_autonomy_ceiling", {}) if isinstance(old_policy, dict) else {}
    old_reasons = old_policy.get("titan_autonomy_change_reason", {}) if isinstance(old_policy, dict) else {}
    ranks = {"shadow": 0, "supervised": 1, "autonomous": 2}
    if isinstance(declared_autonomy, dict) and isinstance(old_ceilings, dict):
        for titan, new_phase in declared_autonomy.items():
            old_phase = old_ceilings.get(titan)
            if old_phase not in ranks or new_phase not in ranks:
                continue
            if new_phase == old_phase:
                continue
            if not isinstance(autonomy_reasons, dict) or autonomy_reasons.get(titan) == (
                old_reasons.get(titan) if isinstance(old_reasons, dict) else None
            ):
                drift.append(f"titan_autonomy_change_reason.{titan}: ceiling change needs a new reason")
            if ranks[new_phase] < ranks[old_phase]:
                continue
            report_path = repo_root / "docs" / "validation" / "autonomy" / f"{titan}.json"
            try:
                report = json.loads(report_path.read_text(encoding="utf-8"))
                if not (
                    report.get("readyForReview") is True
                    and report.get("titan") == titan
                    and report.get("currentCeiling") == old_phase
                    and report.get("proposedCeiling") == new_phase
                    and report.get("blockers") == []
                ):
                    raise ValueError("report does not match this promotion")
            except (OSError, ValueError, TypeError, AttributeError):
                drift.append(f"titan_autonomy_ceiling.{titan}: promotion needs a matching review report")
for name, said, is_ in checks:
    if said is None:
        drift.append(f"{name}: not declared")
        continue
    if list(said) != list(is_):
        drift.append(f"{name}:\n    declared: {list(said)}\n    enforced: {list(is_)}")

# A Titan that the declaration names but the engine does not enforce is a
# claim the code does not honour, which is exactly what this gate exists to
# catch. Iterating only the engine's registry would miss it.
for titan in sorted(set(declared_scopes) | set(declared_tools) | set(declared_blocked)):
    if titan not in scopes:
        drift.append(f"titan {titan}: declared but the engine does not enforce it")

# The blocked list and the granted list describe the same boundary from two
# sides, so they may never contradict each other. A tool that is both refused
# and granted would leave the worker with a rule it cannot obey.
WORKER_TOOLS = {"bash", "read", "write", "edit", "list_dir"}
for titan, scope in scopes.items():
    granted = set(scope["pythonTools"])
    for tool in scope["toolBlocked"]:
        if tool in WORKER_TOOLS and tool in granted:
            drift.append(f"titan {titan}: {tool!r} is both blocked and granted")

if drift:
    print("The declared policy and the enforced boundary disagree:", file=sys.stderr)
    for entry in drift:
        print(f"  {entry}", file=sys.stderr)
    print("\nUpdate .suit/policy.yaml or the engine so they agree.", file=sys.stderr)
    raise SystemExit(1)

print("declared policy matches the enforced boundary")
PY

echo "PASS: declared policy matches the enforced boundary ($(grep -c '' "$DECLARATION") lines declared)"

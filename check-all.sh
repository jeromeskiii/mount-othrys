#!/usr/bin/env bash
set -euo pipefail

echo "=========================================="
echo " Mount Othrys: Verification "
echo "=========================================="

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PYTHONPATH_TITANS="othrys/src:atlas/src:coeus/src:iapetus/src:talos/src:kronos/src"
# The shared library is checked under the same strict settings as the Titans:
# it holds the sandbox, the command policy and the tool dispatcher.
PY_TITANS="othrys atlas coeus iapetus talos kronos"
if [ -x "$ROOT_DIR/iapetus/.venv/bin/python" ]; then
    PYTHON_BIN="$ROOT_DIR/iapetus/.venv/bin/python"
else
    PYTHON_BIN="python3"
fi

# Runs the same command as CI's `python-titans` job: mypy from inside each
# package directory, which picks up that package's own [tool.mypy] settings
# (several set `strict = true`). The root-level check below does NOT use those
# settings, so without this step the local gate was quietly weaker than CI.
typecheck_python_strict() {
    local titan
    for titan in $PY_TITANS; do
        echo "  > mypy $titan"
        (cd "$titan" && PYTHONPATH="src:../othrys/src:../atlas/src:../coeus/src:../iapetus/src:../talos/src:../kronos/src" \
            "$PYTHON_BIN" -m mypy src)
    done
}

# CI ran `npm run build` on every TypeScript package; the local gate did not,
# so dist/ — which the archived harnesses and bin/mount-othrys both read —
# could silently drift from src/. Builds are part of the gate for that reason.
echo ""
echo "[1/13] TypeScript Builds..."
(cd engine && npm run build)
(cd themis && npm run build)
(cd heracles && npm run build)
# heracles/dist must be loadable by Node ESM, not merely emitted: it once
# shipped extension-less specifiers and could not be imported at all (D-2).
(cd heracles && node --input-type=module -e "await import('./dist/index.js')")
# bin/mount-othrys execs engine/dist/cli.js, so a build that does not emit it
# leaves the CLI broken even though every later step would still pass.
[ -f engine/dist/cli.js ] || { echo "✗ engine/dist/cli.js missing after build"; exit 1; }
echo "✓ TypeScript builds passed!"

echo ""
echo "[2/13] Python Virtualenv Relocation Regression..."
bash scripts/test-setup-venv.sh
echo "✓ Python virtualenv regression check passed!"

echo ""
echo "[3/13] TypeScript Type Checks..."
(cd engine && npx tsc --noEmit)
(cd themis && npx tsc --noEmit)
(cd heracles && npx tsc --noEmit)
echo "✓ TypeScript type checking passed!"

echo ""
echo "[4/13] Python Type Checks (mypy, repo aggregate)..."
PYTHONPATH="$PYTHONPATH_TITANS" "$PYTHON_BIN" -m mypy othrys/src atlas/src coeus/src iapetus/src talos/src kronos/src
echo "✓ Python type checking passed!"

echo ""
echo "[5/13] Python Type Checks (mypy, per-package strict — mirrors CI)..."
typecheck_python_strict
echo "✓ Python strict type checking passed!"

echo ""
echo "[6/13] TypeScript Tests (vitest)..."
(cd engine && npm test -- --run)
(cd themis && npm test -- --run)
(cd heracles && npm test -- --run)
echo "✓ TypeScript tests passed!"

echo ""
echo "[7/13] Python Tests (pytest)..."
PYTHONPATH="$PYTHONPATH_TITANS" "$PYTHON_BIN" -m pytest -q othrys/tests atlas/tests coeus/tests iapetus/tests talos/tests kronos/tests
echo "✓ Python tests passed!"

echo ""
echo "[8/13] Cross-Language Command Policy Parity..."
bash scripts/check-command-policy-parity.sh
echo "✓ command policy parity passed!"

echo ""
echo "[9/13] Cross-Language Routing Parity..."
sh scripts/check-routing-parity.sh
echo "✓ Routing parity check passed!"

echo ""
echo "[10/13] Declared Policy Matches The Enforced Boundary..."
bash scripts/check-policy-declaration.sh
echo "✓ Declared policy matches the enforced boundary!"

echo ""
echo "[11/13] Security Posture Gate..."
bash scripts/check-security-posture.sh
echo "✓ Security posture gate completed!"

echo ""
echo "[12/13] Stop-Slop Prompt & Prose Gate..."
bash scripts/check-prompt-slop.sh
echo "✓ Stop-slop prompt & prose check passed!"

echo ""
echo "[13/13] Boundary Trials (Adversarial Probes)..."
bash scripts/run-trials.sh
echo "✓ Boundary trials passed!"

echo ""
echo "=========================================="
echo " ALL CHECKS PASSED ✓"
echo "=========================================="
echo "Covered: TypeScript builds + typecheck + tests (engine, themis, heracles);"
echo "         Python virtualenv relocation regression;"
echo "         Python typecheck (aggregate + per-package strict) + tests;"
echo "         cross-language command-policy + routing parity;"
echo "         declared policy matches the enforced boundary;"
echo "         security posture gate (Jarvis-05, when installed);"
echo "         stop-slop prompt & documentation compliance;"
echo "         boundary trials (adversarial probes)."
echo "Not covered: end-to-end agent runs (these need a configured provider key);"
echo "             behaviour outside macOS/Linux; see docs/REMEDIATION.md."

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=/dev/null
source "$ROOT_DIR/scripts/ensure-python-venv.sh"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/mount-othrys-venv.XXXXXX")"
trap 'cd "$ROOT_DIR"; rm -rf "$tmp_dir"' EXIT

python3 -m venv "$tmp_dir/.venv"
printf '#!/definitely/missing/python\n' > "$tmp_dir/.venv/bin/pip"
chmod +x "$tmp_dir/.venv/bin/pip"

cd "$tmp_dir"
ensure_python_venv .venv

"$tmp_dir/.venv/bin/pip" --version >/dev/null
"$tmp_dir/.venv/bin/python" -m pip --version >/dev/null
printf 'PASS: stale Python virtualenv launchers are repaired\n'

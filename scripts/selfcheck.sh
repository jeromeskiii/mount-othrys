#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT_DIR"

required_files=(
  "bin/mount-othrys"
  "engine/dist/cli.js"
  "engine/dist/routing/routing.table.json"
)

for file in "${required_files[@]}"; do
  if [[ ! -f "$file" ]]; then
    echo "FAIL: missing $file; run 'npm run setup' or 'npm run build'" >&2
    exit 1
  fi
done

bash -n bin/mount-othrys
node --check engine/dist/cli.js

status_output="$(bash bin/mount-othrys status)"
grep -q "TypeScript engine built" <<<"$status_output"

route_json="$(bash bin/mount-othrys route --json "produce a Hello World response")"
node -e '
const route = JSON.parse(process.argv[1]);
if (!route.titan || !route.mode || !route.reason) process.exit(1);
' "$route_json"

echo "PASS: Mount Othrys self-check (artifacts, CLI syntax, status, routing)"

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT_DIR"

if [[ ! -f engine/dist/cli.js ]]; then
  echo "FAIL: engine is not built; run 'npm run setup' or 'npm run build'" >&2
  exit 1
fi

route_json="$(bash bin/mount-othrys route --json "produce a Hello World response")"
node -e '
const route = JSON.parse(process.argv[1]);
if (!route.titan || !route.mode) process.exit(1);
console.log(`PASS: route smoke (${route.titan})`);
' "$route_json"

config_file="$ROOT_DIR/.othrys/config.json"
has_config_key="$(node -e '
const fs = require("fs");
const file = process.argv[1];
if (!fs.existsSync(file)) process.exit(0);
try {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  process.stdout.write(Object.keys(config.apiKeys ?? {}).length > 0 ? "yes" : "no");
} catch {
  process.stdout.write("no");
}
' "$config_file")"

if [[ -z "${OPENAI_API_KEY:-}" && -z "${ANTHROPIC_API_KEY:-}" && "$has_config_key" != "yes" ]]; then
  echo "SKIP: live provider smoke (no configured provider credential)"
  exit 0
fi

smoke_dir="$(mktemp -d "${TMPDIR:-/tmp}/mount-othrys-smoke.XXXXXX")"
result_file="$smoke_dir/result.json"
trap 'rm -rf "$smoke_dir"' EXIT

bash bin/mount-othrys ask \
  --titan talos \
  --json \
  --workdir "$smoke_dir" \
  "Reply with exactly SMOKE_OK. Do not create or modify files." >"$result_file"

node -e '
const result = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
if (result.status !== "completed" || result.verification?.passed !== true || !result.output) process.exit(1);
console.log(`PASS: live smoke (mode=${result.mode}, status=${result.status})`);
' "$result_file"

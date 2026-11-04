#!/usr/bin/env bash
# Run the adversarial boundary trials for Mount Othrys.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
node "$ROOT/trials/runner.mjs"

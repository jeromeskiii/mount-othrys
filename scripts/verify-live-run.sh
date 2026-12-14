#!/usr/bin/env bash
# Verifies Mount Othrys runs end to end, twice, with fresh nonces.
#
# The engine assigns its own run id; the caller cannot pass one. This harness
# labels each wrapper run, recovers the engine run id from the JSON result,
# and checks that the journal record under <workdir>/.sisyphus/runs/ belongs
# to that run.
#
# Provider selection:
#   - a credential (OPENAI_API_KEY, ANTHROPIC_API_KEY, MARTLLM_API_KEY, or a
#     persisted key) drives the live provider and real model reasoning.
#     MartLLM also needs OTHRYS_MARTLLM_MODEL; deepseek/deepseek-v4-flash is
#     used when it is unset.
#   - OTHRYS_HUMANIZER_URL points the run at a local OpenAI-compatible server,
#     such as llama-server or Ollama.
#   - with neither, a loopback echo provider runs a scripted model. That proves
#     the CLI, router, sandbox, worker, provider transport, journal, and result
#     plumbing, but not model reasoning.
#
# Usage: bash scripts/verify-live-run.sh [--keep]

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT_DIR"

KEEP=0
for argument in "$@"; do
    case "$argument" in
        --keep) KEEP=1 ;;
        *) echo "usage: bash scripts/verify-live-run.sh [--keep]" >&2; exit 2 ;;
    esac
done

if [[ ! -f engine/dist/cli.js ]]; then
    echo "FAIL: engine/dist/cli.js missing; run (cd engine && npm run build)" >&2
    exit 1
fi
if [[ ! -x talos/.venv/bin/python ]]; then
    echo "FAIL: talos/.venv missing; run bash setup.sh" >&2
    exit 1
fi

BUNDLE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/othrys-verify-run.XXXXXX")"
STUB_PID=""
CONFIG_BACKUP="$BUNDLE_DIR/config.backup.json"
CONFIG_EXISTED=0
CLEANUP_DONE=0

restore_config() {
    if [[ "$CONFIG_EXISTED" -eq 1 ]]; then
        cp "$CONFIG_BACKUP" .othrys/config.json
    else
        rm -f .othrys/config.json
    fi
    rm -f .othrys/config.json.lock
}

cleanup() {
    local status=$?
    if [[ "$CLEANUP_DONE" -eq 0 ]]; then
        CLEANUP_DONE=1
        restore_config
        if [[ -n "$STUB_PID" ]]; then
            kill "$STUB_PID" 2>/dev/null || true
            wait "$STUB_PID" 2>/dev/null || true
        fi
        if [[ "$status" -eq 0 && "$KEEP" -eq 0 ]]; then
            rm -rf "$BUNDLE_DIR"
        else
            echo "ARTIFACTS=$BUNDLE_DIR"
        fi
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -f .othrys/config.json ]]; then
    cp .othrys/config.json "$CONFIG_BACKUP"
    CONFIG_EXISTED=1
fi

git status --porcelain >"$BUNDLE_DIR/repo-before.txt"
ls -A .othrys .sisyphus >"$BUNDLE_DIR/dirs-before.txt" 2>/dev/null || true

persisted_key_count() {
    node -e '
const fs = require("fs");
const file = process.argv[1];
if (!fs.existsSync(file)) { process.stdout.write("0"); process.exit(0); }
try {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  process.stdout.write(String(Object.keys(config.apiKeys ?? {}).length));
} catch { process.stdout.write("0"); }
' .othrys/config.json
}

write_stub_provider() {
    cat >"$BUNDLE_DIR/stub_provider.py" <<'PY'
import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

log_path = sys.argv[2]
TOKEN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self._send({"object": "list", "data": [{"id": "othrys-stub", "object": "model"}]})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length) or b"{}")
        prompt = ""
        for message in payload.get("messages") or []:
            if message.get("role") == "user":
                prompt = str(message.get("content") or "")
        match = TOKEN.search(prompt)
        token = match.group(0) if match else ""
        with open(log_path, "a") as log:
            log.write(json.dumps({"path": self.path, "token": token}) + "\n")
        self._send({
            "id": "chatcmpl-othrys-stub",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": payload.get("model", "stub"),
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": token or "no token"},
                "finish_reason": "stop",
            }],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        })

    def _send(self, document):
        body = json.dumps(document).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
PY
}

free_port() {
    python3 -c 'import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()'
}

wait_for_stub() {
    python3 - "$1" <<'PY'
import sys
import time
import urllib.request

url = f"http://127.0.0.1:{sys.argv[1]}/v1/models"
for _ in range(100):
    try:
        urllib.request.urlopen(url, timeout=0.5).read()
        raise SystemExit(0)
    except Exception:
        time.sleep(0.1)
raise SystemExit(1)
PY
}

KEY_COUNT="$(persisted_key_count)"
if [[ -n "${OPENAI_API_KEY:-}" ]]; then
    PROVIDER_MODE="live"
    PROVIDER="openai"
elif [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
    PROVIDER_MODE="live"
    PROVIDER="anthropic"
elif [[ -n "${MARTLLM_API_KEY:-}" ]]; then
    PROVIDER_MODE="live"
    PROVIDER="martllm"
    export OTHRYS_PROVIDER="martllm"
    export OTHRYS_MARTLLM_MODEL="${OTHRYS_MARTLLM_MODEL:-deepseek/deepseek-v4-flash}"
elif [[ -n "${OTHRYS_HUMANIZER_URL:-}" ]]; then
    PROVIDER_MODE="live"
    PROVIDER="humanizer"
elif [[ "$KEY_COUNT" != "0" ]]; then
    PROVIDER_MODE="live"
    PROVIDER="$(./bin/mount-othrys config show | awk '/^provider:/ {print $2}')"
else
    PROVIDER_MODE="stub"
    PROVIDER="humanizer"
    write_stub_provider
    STUB_PORT="$(free_port)"
    python3 "$BUNDLE_DIR/stub_provider.py" "$STUB_PORT" "$BUNDLE_DIR/stub-requests.jsonl" \
        >"$BUNDLE_DIR/stub.out" 2>&1 &
    STUB_PID=$!
    if ! wait_for_stub "$STUB_PORT"; then
        echo "FAIL: stub provider did not start on 127.0.0.1:$STUB_PORT" >&2
        cat "$BUNDLE_DIR/stub.out" >&2 || true
        exit 1
    fi
    export OTHRYS_HUMANIZER_URL="http://127.0.0.1:$STUB_PORT"
fi

./bin/mount-othrys config set provider "$PROVIDER" >/dev/null

echo "PROVIDER_MODE=$PROVIDER_MODE"
if [[ "$PROVIDER_MODE" = "stub" ]]; then
    echo "PROVIDER_NOTE=no credential configured; a local echo provider runs the pipeline without model reasoning"
fi
echo "PROVIDER=$PROVIDER"

run_once() {
    local label="$1"
    local nonce="$2"
    local run_dir="$3"
    local workdir="$4"
    mkdir -p "$run_dir" "$workdir"

    python3 - "$run_dir" "$nonce" "$ROOT_DIR" "$label" "$workdir" <<'PY'
import os
import signal
import subprocess
import sys
import time

run_dir, nonce, root, label, workdir = sys.argv[1:6]
prompt = f"Return exactly this token and nothing else: {nonce}"
command = [
    "bash", os.path.join(root, "bin", "mount-othrys"),
    "ask", "--json",
    "--workdir", workdir,
    prompt,
]

print(f"HARNESS_RUN_ID={label}")
print("COMMAND=" + " ".join(command))

started = time.monotonic()
with open(os.path.join(run_dir, "harness.log"), "w") as log:
    process = subprocess.Popen(
        command,
        cwd=root,
        stdout=subprocess.PIPE,
        stderr=log,
        text=True,
        start_new_session=True,
    )
    try:
        stdout, _ = process.communicate(timeout=240)
        exit_code = process.returncode
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        stdout, _ = process.communicate()
        exit_code = 124

elapsed = time.monotonic() - started
with open(os.path.join(run_dir, "result.json"), "w") as result:
    result.write(stdout)

print(f"EXIT_CODE={exit_code}")
print(f"ELAPSED_SECONDS={elapsed:.1f}")
raise SystemExit(exit_code)
PY
}

verify_run() {
    local run_dir="$1"
    local nonce="$2"
    local workdir="$3"
    local other_nonce="${4:-}"
    local prior_run_id="${5:-}"

    python3 - "$run_dir" "$nonce" "$workdir" "$other_nonce" "$prior_run_id" <<'PY'
import json
import os
import sys

run_dir, nonce, workdir = sys.argv[1:4]
other_nonce = sys.argv[4] if len(sys.argv) > 4 else ""
prior_run_id = sys.argv[5] if len(sys.argv) > 5 else ""
failures = []


def fail(message):
    failures.append(message)


try:
    with open(os.path.join(run_dir, "result.json")) as handle:
        result = json.load(handle)
except Exception as error:
    print("RESULT=fail")
    print(f"FAILURE=unreadable result.json: {error}")
    raise SystemExit(1)


def response_texts(row):
    texts = []
    output = row.get("output")
    if isinstance(output, str):
        try:
            nested = json.loads(output)
        except Exception:
            nested = None
        if isinstance(nested, dict):
            for key in ("output", "summary", "message"):
                value = nested.get(key)
                if isinstance(value, str):
                    texts.append(value)
        else:
            texts.append(output)
    for key in ("target_responses", "responses", "result"):
        value = row.get(key)
        if isinstance(value, str):
            texts.append(value)
        elif isinstance(value, list):
            texts.extend(str(item) for item in value)
    return texts


texts = response_texts(result)
metadata = result.get("metadata") if isinstance(result.get("metadata"), dict) else {}
run_id = metadata.get("runId")

if result.get("status") != "completed":
    fail(f"status is {result.get('status')!r}, not 'completed'")
if (result.get("verification") or {}).get("passed") is not True:
    fail("verification.passed is not true")
if not any(nonce in text for text in texts):
    fail("nonce is absent from the response fields")
if not run_id:
    fail("result has no metadata.runId")

journal_record = None
journal_path = os.path.join(workdir, ".sisyphus", "runs", f"{run_id}.json") if run_id else ""
if run_id:
    if not os.path.isfile(journal_path):
        fail(f"journal record missing: {journal_path}")
    else:
        try:
            with open(journal_path) as handle:
                journal_record = json.load(handle)
        except Exception as error:
            fail(f"journal record unreadable: {error}")
        else:
            if journal_record.get("id") != run_id:
                fail("journal id does not match metadata.runId")
            if journal_record.get("status") != "completed":
                fail(f"journal status is {journal_record.get('status')!r}")
            if nonce not in (journal_record.get("prompt") or ""):
                fail("journal prompt does not belong to this nonce")
            if nonce not in (journal_record.get("output") or ""):
                fail("journal output does not carry this nonce")

prior_record_kept = None
if prior_run_id:
    prior_path = os.path.join(workdir, ".sisyphus", "runs", f"{prior_run_id}.json")
    prior_record_kept = os.path.isfile(prior_path)
    if prior_record_kept:
        try:
            with open(prior_path) as handle:
                prior_record = json.load(handle)
        except Exception as error:
            fail(f"earlier run record is unreadable: {error}")
        else:
            if prior_record.get("id") != prior_run_id:
                fail(f"earlier run record was overwritten by run {prior_record.get('id')}")

leaked = []
if other_nonce:
    if any(other_nonce in text for text in texts):
        leaked.append("response")
    if journal_record is not None and other_nonce in json.dumps(journal_record):
        leaked.append("own journal record")
    if leaked:
        fail(f"previous nonce leaked into {sorted(set(leaked))}")

if prior_run_id and not prior_record_kept:
    fail(f"the earlier run record disappeared: {prior_run_id}")

print(f"NONCE={nonce}")
print(f"ENGINE_RUN_ID={run_id or ''}")
print(f"RUN_STATUS={result.get('status')}")
print(f"VERIFICATION_PASSED={str((result.get('verification') or {}).get('passed')).lower()}")
print(f"NONCE_IN_RESPONSE_FIELD={str(any(nonce in text for text in texts)).lower()}")
print(f"JOURNAL_RECORD_MATCHES_RUN={str(journal_record is not None).lower()}")
print(f"CROSS_RUN_LEAK={str(bool(leaked)).lower()}")
if prior_run_id:
    print(f"PRIOR_RUN_RECORD_KEPT={str(bool(prior_record_kept)).lower()}")
print(f"WORKDIR={workdir}")

if failures:
    print("RESULT=fail")
    for failure in failures:
        print(f"FAILURE={failure}")
    raise SystemExit(1)

print("RESULT=pass")
raise SystemExit(0)
PY
}

NONCE_1="$(python3 -c 'import uuid; print(uuid.uuid4())')"
NONCE_2="$(python3 -c 'import uuid; print(uuid.uuid4())')"
HARNESS_ID_1="verify-$(date -u +%Y%m%dT%H%M%SZ)-$(python3 -c 'import uuid; print(uuid.uuid4().hex[:12])')"
HARNESS_ID_2="verify-$(date -u +%Y%m%dT%H%M%SZ)-$(python3 -c 'import uuid; print(uuid.uuid4().hex[:12])')"
WORKDIR="$BUNDLE_DIR/project"

STATUS=0
FIRST_RUN_ID=""
run_once "$HARNESS_ID_1" "$NONCE_1" "$BUNDLE_DIR/run1" "$WORKDIR" || STATUS=$?
if [[ "$STATUS" -eq 0 ]]; then
    verify_run "$BUNDLE_DIR/run1" "$NONCE_1" "$WORKDIR" || STATUS=$?
    FIRST_RUN_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["metadata"]["runId"])' "$BUNDLE_DIR/run1/result.json" 2>/dev/null || true)"
else
    echo "FAIL: first run exited $STATUS"
    tail -n 40 "$BUNDLE_DIR/run1/harness.log" 2>/dev/null || true
fi

SECOND_STATUS=0
run_once "$HARNESS_ID_2" "$NONCE_2" "$BUNDLE_DIR/run2" "$WORKDIR" || SECOND_STATUS=$?
if [[ "$SECOND_STATUS" -eq 0 ]]; then
    verify_run "$BUNDLE_DIR/run2" "$NONCE_2" "$WORKDIR" "$NONCE_1" "$FIRST_RUN_ID" || SECOND_STATUS=$?
else
    echo "FAIL: second run exited $SECOND_STATUS"
    tail -n 40 "$BUNDLE_DIR/run2/harness.log" 2>/dev/null || true
fi
if [[ "$SECOND_STATUS" -ne 0 ]]; then
    STATUS=1
fi

if ! ./bin/mount-othrys audit-verify --workdir "$WORKDIR"; then
    echo "AUDIT_TRAIL=fail"
    STATUS=1
else
    echo "AUDIT_TRAIL=verified"
fi

if [[ "$PROVIDER_MODE" = "stub" ]]; then
    if [[ -f "$BUNDLE_DIR/stub-requests.jsonl" ]]; then
        if ! python3 - "$BUNDLE_DIR/stub-requests.jsonl" "$NONCE_1" "$NONCE_2" <<'PY'
import json
import sys

path, first, second = sys.argv[1:4]
tokens = []
with open(path) as handle:
    for line in handle:
        tokens.append(json.loads(line).get("token", ""))
print(f"STUB_REQUESTS={len(tokens)}")
print(f"STUB_SAW_NONCE_1={str(first in tokens).lower()}")
print(f"STUB_SAW_NONCE_2={str(second in tokens).lower()}")
if first not in tokens or second not in tokens:
    raise SystemExit(1)
PY
        then
            echo "FAIL: the stub provider did not receive both nonces"
            STATUS=1
        fi
    else
        echo "FAIL: the stub provider logged no requests"
        STATUS=1
    fi
fi

restore_config
if [[ -n "$STUB_PID" ]]; then
    kill "$STUB_PID" 2>/dev/null || true
    wait "$STUB_PID" 2>/dev/null || true
    STUB_PID=""
fi

echo "--- REPOSITORY STATE ---"
git status --short
git diff --check
git status --porcelain >"$BUNDLE_DIR/repo-after.txt"
ls -A .othrys .sisyphus >"$BUNDLE_DIR/dirs-after.txt" 2>/dev/null || true
if diff -u "$BUNDLE_DIR/repo-before.txt" "$BUNDLE_DIR/repo-after.txt" \
    && diff -u "$BUNDLE_DIR/dirs-before.txt" "$BUNDLE_DIR/dirs-after.txt" >/dev/null; then
    echo "REPO_UNCHANGED=true"
else
    echo "REPO_UNCHANGED=false"
    STATUS=1
fi

echo "EXIT_STATUS=$STATUS"
exit "$STATUS"

.PHONY: all test typecheck typecheck-ts typecheck-py typecheck-py-strict build check check-setup check-policy check-posture check-slop check-routing-parity check-command-policy-parity trials clean setup

PYTHONPATH := othrys/src:atlas/src:coeus/src:iapetus/src:talos/src:kronos/src
PY_TITANS := othrys atlas coeus iapetus talos kronos
PYTHON_BIN := $(if $(wildcard iapetus/.venv/bin/python),"$(abspath iapetus/.venv/bin/python)",python3)

all: check

setup:
	./setup.sh

build:
	cd engine && npm run build
	cd themis && npm run build
	cd heracles && npm run build
	cd heracles && node --input-type=module -e "await import('./dist/index.js')"
	[ -f engine/dist/cli.js ] || { echo "✗ engine/dist/cli.js missing after build"; exit 1; }

typecheck-ts:
	cd engine && npx tsc --noEmit
	cd themis && npx tsc --noEmit
	cd heracles && npx tsc --noEmit

typecheck-py:
	PYTHONPATH=$(PYTHONPATH) $(PYTHON_BIN) -m mypy othrys/src atlas/src coeus/src iapetus/src talos/src kronos/src

# Mirrors CI's `python-titans` job: mypy from inside each package directory so
# that package's own [tool.mypy] settings (several are `strict = true`) apply.
# The aggregate target above does not use them, so without this the local gate
# was weaker than CI.
typecheck-py-strict:
	@for t in $(PY_TITANS); do \
		echo "  mypy (strict) $$t"; \
		( cd $$t && PYTHONPATH=src:../othrys/src:../atlas/src:../coeus/src:../iapetus/src:../talos/src:../kronos/src $(PYTHON_BIN) -m mypy src ) || exit 1; \
	done

typecheck: typecheck-ts typecheck-py typecheck-py-strict

test-ts:
	cd engine && npm test -- --run
	cd themis && npm test -- --run
	cd heracles && npm test -- --run

test-py:
	PYTHONPATH=$(PYTHONPATH) $(PYTHON_BIN) -m pytest -q othrys/tests atlas/tests coeus/tests iapetus/tests talos/tests kronos/tests

test: test-ts test-py

check-setup:
	bash scripts/test-setup-venv.sh

check-policy:
	bash scripts/check-policy-declaration.sh

# The cross-language parity gates run in CI and in check-all.sh, so the local
# gate has to run them too; otherwise `make check` is weaker than CI.
check-routing-parity:
	sh scripts/check-routing-parity.sh

check-command-policy-parity:
	bash scripts/check-command-policy-parity.sh

check-posture:
	bash scripts/check-security-posture.sh

check-slop:
	bash scripts/check-prompt-slop.sh

trials:
	bash scripts/run-trials.sh

# Builds are part of the gate: CI ran them, the local target did not, so a
# build break (or a dist/ that no longer matches src/) went unnoticed locally.
check: build typecheck test check-setup check-command-policy-parity check-routing-parity check-policy check-posture check-slop trials

clean:
	cd engine && npm run clean || true
	cd themis && npm run clean || true
	cd heracles && npm run clean || true
	find . -type d \( -name "__pycache__" -o -name ".mypy_cache" -o -name ".pytest_cache" -o -name ".ruff_cache" -o -name ".benchmarks" \) -exec rm -rf {} +
	find . -type f -name ".DS_Store" -delete

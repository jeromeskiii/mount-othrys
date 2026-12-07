"""Guard the build wiring against references to scripts that do not exist.

A Makefile target that invokes a missing script fails only when someone runs
that target, so a deletion can leave the local gate broken while every test
suite stays green. ``check-posture`` pointed at ``scripts/check-security-posture.sh``
after that script was removed, which made ``make check`` exit 127.
"""

from __future__ import annotations

import re
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_SCRIPT_INVOCATION = re.compile(r"^(?:\t| {4})?(?:bash|sh)\s+(scripts/[\w.-]+\.sh)\b", re.MULTILINE)


def _referenced_scripts() -> set[str]:
    text = (_ROOT / "Makefile").read_text(encoding="utf-8")
    return set(_SCRIPT_INVOCATION.findall(text))


def test_makefile_references_only_existing_scripts() -> None:
    referenced = _referenced_scripts()
    assert referenced, "the Makefile parser matched no script invocations"

    missing = sorted(name for name in referenced if not (_ROOT / name).is_file())
    assert missing == [], f"Makefile invokes missing scripts: {', '.join(missing)}"

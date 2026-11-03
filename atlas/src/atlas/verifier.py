from __future__ import annotations

import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from othrys import DEFAULT_TIMEOUT, MAX_OUTPUT_CHARS
from othrys.command_policy import parse_command
from othrys.sandbox import SandboxUnavailableError, run_isolated
from .boulder import Task, Verification
from .llm import AtlasLLM
from .prompts import VERIFIER_SYSTEM, build_verifier_prompt


def _truncate(text: str, max_chars: int = MAX_OUTPUT_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + f"\n... [truncated to {max_chars} chars]"


_VERDICT_RE = re.compile(r"^VERDICT:\s*(PASS|FAIL|INCONCLUSIVE)\s*$", re.MULTILINE | re.IGNORECASE)


@dataclass
class VerifyResult:
    verdict: str
    reason: str
    next_step: str
    raw: str
    all_passed: bool

def _check_code_integrity(workdir: Path) -> Verification | None:
    """Implicit integrity check (LSP-First principle)."""
    py_files = [
        f for f in workdir.glob("**/*.py")
        if ".venv" not in f.parts and "node_modules" not in f.parts
    ]
    if not py_files:
        return None

    try:
        cmd = [sys.executable, "-m", "py_compile"] + [str(f.relative_to(workdir)) for f in py_files[:20]]
        proc = run_isolated(cmd, workdir=workdir, timeout=30)
        if proc.returncode != 0:
            return Verification(
                command="lsp_integrity_check",
                description="Implicit code integrity check (syntax/types)",
                passed=False,
                output=f"LSP Integrity Failure:\n{proc.stderr}"
            )
    except SandboxUnavailableError as error:
        return Verification(
            command="lsp_integrity_check",
            description="Implicit code integrity check (syntax/types)",
            passed=False,
            output=str(error),
        )
    except subprocess.TimeoutExpired as error:
        return Verification(
            command="lsp_integrity_check",
            description="Implicit code integrity check (syntax/types)",
            passed=False,
            output=f"Integrity check timed out: {error}",
        )
    except Exception as error:
        return Verification(
            command="lsp_integrity_check",
            description="Implicit code integrity check (syntax/types)",
            passed=False,
            output=f"Integrity check could not run: {type(error).__name__}: {error}",
        )
    return None


def run_verifications(task: Task, workdir: Path) -> list[Verification]:
    out: list[Verification] = []

    # 1. LSP-First Integrity Check
    integrity = _check_code_integrity(workdir)
    if integrity:
        out.append(integrity)

    # 2. Defined Verifications
    for v in task.verifications:
        if not v.command:
            out.append(Verification(command="", description=v.description, passed=None, output="(manual check)"))
            continue
        decision = parse_command(v.command)
        if decision.argv is None:
            out.append(
                Verification(
                    command=v.command,
                    description=v.description,
                    passed=False,
                    output=decision.reason or "Refused: command is not permitted",
                )
            )
            continue
        try:
            proc = run_isolated(
                decision.argv,
                workdir=workdir,
                timeout=DEFAULT_TIMEOUT,
                env={k: v for k, v in os.environ.items() if not k.endswith(("API_KEY", "SECRET", "TOKEN", "PASSWORD"))},
            )
            output = f"[exit {proc.returncode}]\n"
            if proc.stdout:
                output += proc.stdout
            if proc.stderr:
                output += f"\n--- stderr ---\n{proc.stderr}"
            out.append(
                Verification(
                    command=v.command,
                    description=v.description,
                    passed=(proc.returncode == 0),
                    output=_truncate(output),
                )
            )
        except SandboxUnavailableError as error:
            out.append(
                Verification(
                    command=v.command,
                    description=v.description,
                    passed=False,
                    output=str(error),
                )
            )
        except subprocess.TimeoutExpired as e:
            out_str = e.stdout.decode("utf-8", errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
            err_str = e.stderr.decode("utf-8", errors="replace") if isinstance(e.stderr, bytes) else (e.stderr or "")
            partial = out_str + err_str
            out.append(
                Verification(
                    command=v.command,
                    description=v.description,
                    passed=False,
                    output=f"[TIMEOUT]\n{_truncate(partial)}",
                )
            )
    return out


def adjudicate(llm: AtlasLLM, task: Task, results: list[Verification]) -> VerifyResult:
    runnable = [r for r in results if r.command]
    failed = [r for r in results if r.passed is False]
    if failed:
        return VerifyResult(
            verdict="FAIL",
            reason=f"{len(failed)} verification check(s) failed.",
            next_step="Correct the failed checks and run verification again.",
            raw="(deterministic failure)",
            all_passed=False,
        )
    if runnable and all(r.passed for r in runnable):
        return VerifyResult(
            verdict="PASS",
            reason=f"All {len(runnable)} verification command(s) exited 0.",
            next_step="",
            raw="(short-circuit: all green)",
            all_passed=True,
        )
    if not results:
        return VerifyResult(
            verdict="INCONCLUSIVE",
            reason="No verification evidence was produced for this task.",
            next_step="Add and run at least one verification before marking the task complete.",
            raw="(no verification evidence)",
            all_passed=False,
        )

    user = build_verifier_prompt(
        task_title=f"{task.phase} — {task.title}",
        deliverable=task.deliverable,
        verifications=[(r.command, r.description, r.output) for r in results],
    )
    raw = llm.call(VERIFIER_SYSTEM, [{"role": "user", "content": user}], max_tokens=1500)
    m = _VERDICT_RE.search(raw)
    verdict = (m.group(1).upper() if m else "INCONCLUSIVE")
    reason = ""
    next_step = ""
    for line in raw.splitlines():
        if line.upper().startswith("REASON:"):
            reason = line.split(":", 1)[1].strip()
        elif line.upper().startswith("NEXT:"):
            next_step = line.split(":", 1)[1].strip()
    return VerifyResult(
        verdict=verdict,
        reason=reason or raw[:300],
        next_step=next_step,
        raw=raw,
        all_passed=(verdict == "PASS"),
    )

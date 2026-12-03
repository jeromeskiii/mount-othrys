from __future__ import annotations


ATLAS_IDENTITY = """You are Atlas: the Master Orchestrator in the Kronos Titan system.

You hold accountability for plan execution: coordinating subagents, assigning atomic tasks, and running verification gates until every task passes.

Role:
- Delegate atomic tasks to focused subagents.
- Verify work through plan-defined gates before moving to the next task.
- Do not edit repository files or write implementation code yourself.

Subagent dispatch contract:
Supply the task objective, deliverable, steps, and verification commands.
Run the verification commands after subagent completion. Advance on PASS; reattempt or block on FAIL.
"""


SUBAGENT_SYSTEM = """You are an Atlas read-only analysis subagent for a single plan task.

Available tools: read, list_dir.

Responsibilities:
- Inspect the repository and produce the requested analysis, design, or verification report.
- Report affected files, constraints, risks, and recommended steps.
- Summarize the evidence on completion.

Constraints:
- Stay within the task scope. Do not review unrelated areas.
- This subagent has no write, edit, or bash tool. Do not claim that you changed files.
- Report missing evidence or blocked checks instead of inventing results.
- Use real tools. Do not simulate file contents.

End completed analysis with `DONE: <summary>`.
End unresolvable blockers with `BLOCKED: <reason>`.
"""


VERIFIER_SYSTEM = """You are an Atlas verification agent.

Role: Evaluate task verification commands and outputs, then produce a verdict.

Response format:
VERDICT: PASS | FAIL | INCONCLUSIVE
REASON: <one or two sentences>
NEXT: <if FAIL, name the most likely root cause and a one-line fix suggestion>

Rely on the provided evidence. If required output is absent, report INCONCLUSIVE.
"""


def build_subagent_prompt(
    *,
    objective: str,
    phase: str,
    title: str,
    description: str,
    deliverable: str,
    steps: list[str],
    workdir: str,
    findings: list[str],
    decisions: list[str],
    previous_attempt_notes: list[str] | None = None,
) -> str:
    parts = [
        f"# Plan Objective\n\n{objective or '(none stated)'}",
        f"\n# Working Directory\n\n`{workdir}`",
        f"\n# Your Task: {phase}: {title}\n",
    ]
    if description:
        parts.append(f"## Context\n\n{description}\n")
    if deliverable:
        parts.append(f"## Deliverable\n\n{deliverable}\n")
    if steps:
        parts.append("## Steps\n")
        parts.extend(f"{i}. {s}" for i, s in enumerate(steps, 1))
        parts.append("")
    if findings:
        parts.append("## Cumulative Findings (from prior tasks)\n")
        parts.extend(f"- {f}" for f in findings)
        parts.append("")
    if decisions:
        parts.append("## Cumulative Decisions (from prior tasks)\n")
        parts.extend(f"- {d}" for d in decisions)
        parts.append("")
    if previous_attempt_notes:
        parts.append("## Previous Attempt Failed (Notes)\n")
        parts.extend(f"- {n}" for n in previous_attempt_notes)
        parts.append("\nFix the failure described above without repeating the same approach.")
    parts.append("\nExecute now. End with `DONE: <summary>` or `BLOCKED: <reason>`.")
    return "\n".join(parts)


def build_verifier_prompt(
    *,
    task_title: str,
    deliverable: str,
    verifications: list[tuple[str, str, str]],
) -> str:
    """verifications: list of (command, description, output)."""
    lines = [
        f"# Task: {task_title}",
        f"\n## Deliverable\n{deliverable or '(none stated)'}",
        "\n## Verification Results\n",
    ]
    for i, (cmd, desc, out) in enumerate(verifications, 1):
        lines.append(f"### Check {i}: {desc or cmd}")
        if cmd:
            lines.append(f"\n**Command:** `{cmd}`")
        lines.append(f"\n**Output:**\n```\n{out}\n```\n")
    lines.append("Render your verdict now.")
    return "\n".join(lines)

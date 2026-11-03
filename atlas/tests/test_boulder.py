from pathlib import Path
import subprocess

from atlas.boulder import (
    Boulder,
    BoulderStatus,
    BoulderStore,
    Task,
    TaskStatus,
    Verification,
)
from atlas.tools import make_dispatcher, tool_specs
from atlas.verifier import adjudicate, run_verifications
from othrys import ToolContext
from othrys.sandbox import SandboxUnavailableError


def test_boulder_lifecycle(tmp_path: Path) -> None:
    store = BoulderStore(tmp_path)
    b = Boulder(
        name="test-boulder",
        plan_path=str(tmp_path / "plan.md"),
        objective="Do the thing",
        tasks=[
            Task(id="t1", phase="Phase 1", title="First", description="", deliverable="", steps=["s1"]),
            Task(id="t2", phase="Phase 2", title="Second", description="", deliverable="", steps=["s1"]),
        ],
    )
    store.save(b)
    assert store.exists("test-boulder")

    loaded = store.load("test-boulder")
    assert loaded.name == "test-boulder"
    assert len(loaded.tasks) == 2
    assert loaded.tasks[0].status == TaskStatus.PENDING
    assert loaded.next_pending().id == "t1"

    loaded.tasks[0].status = TaskStatus.DONE
    loaded.tasks[1].status = TaskStatus.DONE
    assert loaded.is_done()
    loaded.status = BoulderStatus.DONE
    store.save(loaded)

    again = store.load("test-boulder")
    assert again.status == BoulderStatus.DONE
    assert again.next_pending() is None


def test_verification_roundtrip(tmp_path: Path) -> None:
    store = BoulderStore(tmp_path)
    b = Boulder(
        name="verif-test",
        plan_path="x",
        tasks=[
            Task(
                id="t1",
                phase="Phase 1",
                title="V",
                description="",
                deliverable="",
                steps=[],
                verifications=[Verification(command="pytest", description="run tests", passed=True, output="ok")],
            )
        ],
    )
    store.save(b)
    loaded = store.load("verif-test")
    assert loaded.tasks[0].verifications[0].command == "pytest"
    assert loaded.tasks[0].verifications[0].passed is True


def test_artifacts_rendered(tmp_path: Path) -> None:
    store = BoulderStore(tmp_path)
    b = Boulder(
        name="artifacts",
        plan_path="x",
        objective="Test artifacts",
        tasks=[Task(id="t1", phase="Phase 1", title="Hi", description="", deliverable="", steps=[])],
        findings=["found A"],
        decisions=["decided B"],
    )
    store.save(b)
    tl = store.task_list_path("artifacts").read_text()
    assert "Boulder: artifacts" in tl
    assert "t1" in tl
    np = store.notepad_path("artifacts").read_text()
    assert "found A" in np
    assert "decided B" in np


def test_list_all(tmp_path: Path) -> None:
    store = BoulderStore(tmp_path)
    for n in ["a", "b", "c"]:
        store.save(Boulder(name=n, plan_path="p", tasks=[Task(id="t", phase="P1", title="T", description="", deliverable="", steps=[])]))
    names = [b.name for b in store.list_all()]
    assert names == ["a", "b", "c"]


def test_atlas_model_tools_are_read_only(tmp_path: Path) -> None:
    ctx = ToolContext(workdir=tmp_path)

    assert {spec["name"] for spec in tool_specs(ctx)} == {"read", "list_dir"}
    output, is_error = make_dispatcher(ctx)("write", {"path": "blocked.txt", "content": "no"})

    assert is_error
    assert output == "Refused: tool not permitted: write"
    assert not (tmp_path / "blocked.txt").exists()


def test_atlas_verification_rejects_unsafe_command(tmp_path: Path) -> None:
    # Given a plan-derived verification containing shell chaining
    # When Atlas evaluates it
    # Then it is rejected without executing the second command.
    task = Task(
        id="unsafe",
        phase="Phase 1",
        title="Unsafe verification",
        description="",
        verifications=[Verification(command="pytest && touch escaped.txt")],
    )

    results = run_verifications(task, tmp_path)

    assert results[-1].passed is False
    assert "Refused" in results[-1].output
    assert not (tmp_path / "escaped.txt").exists()


def test_atlas_verification_uses_isolated_runner(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict[str, object]] = []

    def fake_run(argv: tuple[str, ...], **kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append({"argv": argv, **kwargs})
        return subprocess.CompletedProcess(argv, 0, "Python 3\n", "")

    monkeypatch.setattr("atlas.verifier.run_isolated", fake_run)
    task = Task(
        id="safe",
        phase="Phase 1",
        title="Safe verification",
        description="",
        verifications=[Verification(command="python3 --version")],
    )

    results = run_verifications(task, tmp_path)

    assert results[-1].passed is True
    assert calls[0]["argv"] == ("python3", "--version")


def test_atlas_integrity_failure_is_not_silent(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "probe.py").write_text("print('probe')\n")

    def unavailable(*args: object, **kwargs: object) -> None:
        raise SandboxUnavailableError("sandbox unavailable")

    monkeypatch.setattr("atlas.verifier.run_isolated", unavailable)
    task = Task(id="integrity", phase="Phase 1", title="Integrity", description="")

    results = run_verifications(task, tmp_path)

    assert results[0].passed is False
    assert "sandbox unavailable" in results[0].output
    assert adjudicate(object(), task, results).all_passed is False


def test_atlas_does_not_pass_without_verification_evidence() -> None:
    task = Task(id="empty", phase="Phase 1", title="Empty", description="")

    result = adjudicate(object(), task, [])

    assert result.verdict == "INCONCLUSIVE"
    assert result.all_passed is False

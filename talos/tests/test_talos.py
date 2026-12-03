import argparse
import json
from types import SimpleNamespace

from talos import cli
from talos.classifier import classify, RequestType
from talos.cli import _first_policy_refusal


def test_trivial_classification():
    rtype, reason = classify("fix the typo in auth.py")
    assert rtype == RequestType.TRIVIAL


def test_explicit_classification():
    rtype, reason = classify("change the add function at line 42 in app/main.py")
    assert rtype == RequestType.EXPLICIT


def test_exploratory_classification():
    rtype, reason = classify("how does the auth middleware work?")
    assert rtype == RequestType.EXPLORATORY


def test_open_ended_classification():
    rtype, reason = classify("refactor the entire auth module")
    assert rtype == RequestType.OPEN_ENDED


def test_ambiguous_classification():
    rtype, reason = classify("maybe add caching? or maybe not, I'm not sure")
    assert rtype == RequestType.AMBIGUOUS


def test_multi_signal_explicit_wins():
    rtype, reason = classify("change line 42 in auth.py and add caching to the login handler")
    assert rtype == RequestType.EXPLICIT


def test_policy_refusal_detection():
    refused = [
        SimpleNamespace(is_error=False, result="ok"),
        SimpleNamespace(is_error=True, result="Refused: path is outside the writable scope"),
    ]
    assert _first_policy_refusal(refused) == "Refused: path is outside the writable scope"
    assert _first_policy_refusal([SimpleNamespace(is_error=False, result="ok")]) is None


def test_ambiguous_json_is_intermediate(
    tmp_path, monkeypatch, capsys
) -> None:
    class FakeLLM:
        def call(self, **_kwargs):
            return "Which option did you mean?"

    monkeypatch.setattr(cli, "_llm", lambda _args: FakeLLM())
    args = argparse.Namespace(
        workdir=str(tmp_path),
        root=".",
        session=False,
        session_id=None,
        message="maybe unsure perhaps",
        stdin=False,
        json=True,
        titan=None,
        titan_args=[],
        model=None,
        api_key=None,
        thinking_budget=32_000,
        max_tokens=16_000,
    )

    cli.cmd_ask(args)

    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "intermediate"
    assert payload["type"] == "ambiguous"
    assert payload["message"] == "Which option did you mean?"


def test_delegation_prompt_structure():
    from talos.delegation import build_delegation_prompt
    prompt = build_delegation_prompt(
        task="Add healthz endpoint",
        outcome="Working /healthz route",
        tools=["bash", "read", "edit"],
        must_do=["Add endpoint to main.py", "Run tests"],
        must_not=["Delete existing code", "Modify unrelated files"],
        context="FastAPI app at /tmp/smoke",
    )
    assert "1. TASK:" in prompt
    assert "2. EXPECTED OUTCOME:" in prompt
    assert "3. REQUIRED TOOLS:" in prompt
    assert "4. MUST DO:" in prompt
    assert "5. MUST NOT DO:" in prompt
    assert "6. CONTEXT:" in prompt
    assert "Add healthz endpoint" in prompt
    assert "FastAPI app at /tmp/smoke" in prompt


def test_session_create_and_load(tmp_path):
    from talos.session import create_session, load_session, delete_session, list_sessions
    s = create_session(titan="coeus", objective="test plan", workdir=tmp_path)
    assert s.session_id.startswith("session_")
    assert s.titan == "coeus"
    assert s.objective == "test plan"
    assert s.status == "active"

    loaded = load_session(s.session_id, tmp_path)
    assert loaded is not None
    assert loaded.session_id == s.session_id

    all_sessions = list_sessions(tmp_path)
    assert any(sess.session_id == s.session_id for sess in all_sessions)
    assert (tmp_path / ".sisyphus" / "talos-sessions" / f"{s.session_id}.json").exists()

    delete_session(s.session_id, tmp_path)
    assert load_session(s.session_id, tmp_path) is None


def test_orchestrator_todo_lifecycle():
    from talos.orchestrator import TalosOrchestrator, TodoStatus
    from pathlib import Path
    orch = TalosOrchestrator(Path("/tmp"))
    t = orch.add("Implement auth", titan="iapetus")
    assert t.id == "todo-001"
    assert t.status == TodoStatus.PENDING

    orch.in_progress(t.id)
    assert orch.todos[0].status == TodoStatus.IN_PROGRESS

    orch.complete(t.id, notes=["done!"])
    assert orch.todos[0].status == TodoStatus.DONE
    assert "done!" in orch.todos[0].notes

    assert orch.is_done()


def test_orchestrator_sync_counter():
    from talos.orchestrator import TalosOrchestrator, make_todo
    from pathlib import Path
    orch = TalosOrchestrator(Path("/tmp"))
    orch.todos.append(make_todo("todo-005", "Fifth task"))
    t = orch.add("Sixth task")
    assert t.id == "todo-006"


def test_cmd_todos_default_persistence(tmp_path, capsys):
    import argparse
    from talos.cli import cmd_todos
    from talos.session import load_session

    # 1. Add todo without --session-id
    args1 = argparse.Namespace(
        workdir=str(tmp_path),
        session_id=None,
        add=["Initial task"],
        titan="",
        json=False,
        done=None,
        cancel=None,
        filter="all",
    )
    cmd_todos(args1)
    out1 = capsys.readouterr().out
    assert "Added: todo-001 — Initial task" in out1

    # 2. Verify default session exists and has the todo
    sess = load_session("default", tmp_path)
    assert sess is not None
    assert len(sess.todos) == 1
    assert sess.todos[0]["id"] == "todo-001"
    assert sess.todos[0]["content"] == "Initial task"

    # 3. Add second todo without --session-id
    args2 = argparse.Namespace(
        workdir=str(tmp_path),
        session_id=None,
        add=["Follow-up task"],
        titan="talos",
        json=False,
        done=None,
        cancel=None,
        filter="all",
    )
    cmd_todos(args2)
    out2 = capsys.readouterr().out
    assert "Added: todo-002 — Follow-up task" in out2

    # 4. List todos without --session-id
    args3 = argparse.Namespace(
        workdir=str(tmp_path),
        session_id=None,
        add=[],
        titan="",
        json=True,
        done=None,
        cancel=None,
        filter="all",
    )
    cmd_todos(args3)
    out3 = capsys.readouterr().out
    assert "todo-001" in out3
    assert "todo-002" in out3

    # 5. Complete todo-001
    args4 = argparse.Namespace(
        workdir=str(tmp_path),
        session_id=None,
        add=[],
        titan="",
        json=False,
        done="todo-001",
        cancel=None,
        filter="all",
    )
    cmd_todos(args4)

    sess_updated = load_session("default", tmp_path)
    assert sess_updated is not None
    assert sess_updated.todos[0]["status"] == "done"


def test_titan_router_plan():
    from talos.titan_router import route_request, TITAN_COEUS
    r = route_request("plan this feature for me")
    assert r.titan == TITAN_COEUS
    assert r.subcommand == "interview"


def test_titan_router_plan_reason():
    from talos.titan_router import route_request
    r = route_request("help me think through this feature")
    assert r.reason == "Planning request detected"


def test_titan_router_atlas():
    from talos.titan_router import route_request, TITAN_ATLAS
    r = route_request("run the atlas boulder")
    assert r.titan == TITAN_ATLAS


def test_titan_router_iapetus():
    from talos.titan_router import route_request, TITAN_IAPETUS
    r = route_request("deep analyze the codebase")
    assert r.titan == TITAN_IAPETUS


def test_titan_router_direct():
    from talos.titan_router import route_request, TITAN_DIRECT
    r = route_request("fix the bug in main.py")
    assert r.titan == TITAN_DIRECT

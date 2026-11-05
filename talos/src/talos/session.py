from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


SESSION_DIR = Path.home() / ".sisyphus" / "talos-sessions"


def _session_dir(workdir: Path | str | None = None) -> Path:
    """Resolve session storage, preferring the active project over host-global state."""
    if workdir is not None:
        return Path(workdir).resolve() / ".sisyphus" / "talos-sessions"
    configured = os.environ.get("TALOS_STATE_DIR")
    return Path(configured).expanduser() if configured else SESSION_DIR


@dataclass
class TalosSession:
    session_id: str
    created_at: str
    updated_at: str
    messages: list[dict[str, Any]] = field(default_factory=list)
    todos: list[dict[str, Any]] = field(default_factory=list)
    titan: str = ""
    objective: str = ""
    status: str = "active"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _ensure_dir(workdir: Path | str | None = None) -> Path:
    directory = _session_dir(workdir)
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def create_session(
    titan: str = "",
    objective: str = "",
    workdir: Path | str | None = None,
) -> TalosSession:
    directory = _ensure_dir(workdir)
    existing = sorted(directory.glob("session_*.json"))
    n = 1
    if existing:
        last = existing[-1].stem
        try:
            n = int(last.split("_")[1]) + 1
        except (IndexError, ValueError):
            n = 1
    sid = f"session_{n:04d}"
    session = TalosSession(
        session_id=sid,
        created_at=_now(),
        updated_at=_now(),
        titan=titan,
        objective=objective,
    )
    _save(session, workdir)
    return session


DEFAULT_SESSION_ID = "default"


def load_session(session_id: str, workdir: Path | str | None = None) -> TalosSession | None:
    directory = _ensure_dir(workdir)
    path = directory / f"{session_id}.json"
    if not path.exists():
        return None
    data = json.loads(path.read_text())
    return TalosSession(**data)


def get_or_create_session(
    session_id: str = DEFAULT_SESSION_ID,
    workdir: Path | str | None = None,
    objective: str = "",
) -> TalosSession:
    existing = load_session(session_id, workdir)
    if existing is not None:
        return existing
    session = TalosSession(
        session_id=session_id,
        created_at=_now(),
        updated_at=_now(),
        objective=objective or f"Session {session_id}",
    )
    _save(session, workdir)
    return session


def save_session(session: TalosSession, workdir: Path | str | None = None) -> None:
    session.updated_at = _now()
    _save(session, workdir)


def _save(session: TalosSession, workdir: Path | str | None = None) -> None:
    directory = _ensure_dir(workdir)
    path = directory / f"{session.session_id}.json"
    tmp = path.with_suffix(f".tmp.{os.getpid()}")
    tmp.write_text(json.dumps(session.__dict__, indent=2, default=str))
    tmp.replace(path)


def append_message(
    session: TalosSession,
    role: str,
    content: str,
    workdir: Path | str | None = None,
) -> TalosSession:
    session.messages.append({"role": role, "content": content, "ts": _now()})
    save_session(session, workdir)
    return session


def update_todos(
    session: TalosSession,
    todos: list[dict[str, Any]],
    workdir: Path | str | None = None,
) -> TalosSession:
    session.todos = todos
    save_session(session, workdir)
    return session


def list_sessions(workdir: Path | str | None = None) -> list[TalosSession]:
    directory = _ensure_dir(workdir)
    out: list[TalosSession] = []
    for p in sorted(directory.glob("session_*.json")):
        try:
            data = json.loads(p.read_text())
            out.append(TalosSession(**data))
        except Exception:
            continue
    return out


def delete_session(session_id: str, workdir: Path | str | None = None) -> None:
    path = _session_dir(workdir) / f"{session_id}.json"
    if path.exists():
        path.unlink()

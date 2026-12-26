"""Each automation's Claude Code compaction window, kept in the ``task_compact`` side store.

The window lives apart from the main migration chain
(``docs/extending/side_schemas.md``) so that builds with and without it share
a database. Reads and writes run in the scheduled-task store's own session,
so a window commits with the task change that sets it. A store that can't be
set up reads as "no window" and refuses to save or clear one.
"""

from __future__ import annotations

import itertools
import logging
import weakref
from collections.abc import Iterable
from pathlib import Path

from sqlalchemy import BigInteger, Integer, column, delete, insert, select, table
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, object_session
from sqlalchemy.sql.expression import TableClause

from omnigent.db.db_models import SqlScheduledTask, Uuid16, current_workspace_id
from omnigent.db.side_schemas import (
    SideStore,
    ensure_side_store,
    register_side_store,
    side_metadata,
)
from omnigent.errors import ErrorCode, OmnigentError

_logger = logging.getLogger(__name__)
_TABLE = "task_compact_windows"
# The engines whose store is set up; others read no windows and save none.
_READY: weakref.WeakSet[Engine] = weakref.WeakSet()
# A session's windows by (workspace id, task id); ``None`` for a task without one.
_SESSION_CACHE_KEY = "omnigent.task_compact_windows"
# Most task ids one window read asks for.
_READ_BATCH = 500


class TaskCompactBase(DeclarativeBase):
    metadata = side_metadata("task_compact")


class SqlTaskCompactWindow(TaskCompactBase):
    """One automation's window; a task without a row keeps Claude Code's default."""

    __tablename__ = _TABLE

    workspace_id: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, default=current_workspace_id
    )
    scheduled_task_id: Mapped[str] = mapped_column(Uuid16(), primary_key=True)
    compact_window_tokens: Mapped[int] = mapped_column(Integer, nullable=False)


TASK_COMPACT = register_side_store(
    SideStore(
        name="task_compact",
        metadata=TaskCompactBase.metadata,
        migrations=Path(__file__).parent / "compact_window_migrations",
    )
)


def prepare_compact_windows(engine: Engine) -> None:
    """Set up the side store for *engine*, or leave its windows unavailable."""
    try:
        ensure_side_store(TASK_COMPACT, engine)
    except Exception:
        _READY.discard(engine)
        _logger.exception("automation compaction windows are unavailable")
        return
    _READY.add(engine)


def _windows_table(session: Session) -> TableClause:
    dialect = session.get_bind().dialect.name
    return table(
        _TABLE,
        column("workspace_id", BigInteger()),
        column("scheduled_task_id", Uuid16()),
        column("compact_window_tokens", Integer()),
        schema=TASK_COMPACT.schema_on(dialect),
    )


def _ready(session: Session) -> bool:
    bind: Engine | Connection = session.get_bind()
    return bind.engine in _READY


def _session_windows(session: Session) -> dict[tuple[int, str], int | None]:
    return session.info.setdefault(_SESSION_CACHE_KEY, {})


def _read_windows(session: Session, keys: Iterable[tuple[int, str]]) -> None:
    """Cache the windows of the tasks *keys* name, in reads of at most ``_READ_BATCH`` ids."""
    cache = _session_windows(session)
    by_workspace: dict[int, list[str]] = {}
    for workspace_id, task_id in keys:
        by_workspace.setdefault(workspace_id, []).append(task_id)
    windows = _windows_table(session)
    for workspace_id, task_ids in by_workspace.items():
        for batch in itertools.batched(task_ids, _READ_BATCH):
            cache.update(dict.fromkeys(((workspace_id, task_id) for task_id in batch), None))
            rows = session.execute(
                select(windows.c.scheduled_task_id, windows.c.compact_window_tokens).where(
                    windows.c.workspace_id == workspace_id,
                    windows.c.scheduled_task_id.in_(batch),
                )
            )
            cache.update({(workspace_id, task_id): tokens for task_id, tokens in rows})


def _unread_task_keys(session: Session) -> set[tuple[int, str]]:
    """The tasks *session* has loaded whose windows it hasn't read yet."""
    cache = _session_windows(session)
    return {
        identity[1]
        for identity in session.identity_map.keys()  # noqa: SIM118 - IdentityMap types no __iter__
        if identity[0] is SqlScheduledTask and identity[1] not in cache
    }


def compact_window_of(row: SqlScheduledTask) -> int | None:
    """Return the task's window, or ``None`` when it has none or the store is unavailable.

    The first lookup for a task also reads the windows of every other task its
    session has loaded, so a page of tasks costs one read per ``_READ_BATCH``.
    """
    session = object_session(row)
    if session is None or not _ready(session):
        return None
    key = (row.workspace_id, row.id)
    cache = _session_windows(session)
    if key not in cache:
        _read_windows(session, _unread_task_keys(session) | {key})
    return cache[key]


def compact_windows_ready(row: SqlScheduledTask) -> bool:
    """Whether the task's window can be read and saved, rather than just absent."""
    session = object_session(row)
    return session is not None and _ready(session)


def save_compact_window(session: Session, row: SqlScheduledTask, tokens: int | None) -> None:
    """Set or clear the task's window in *session*'s transaction.

    :raises OmnigentError: If the store is unavailable, even to clear a window, which
        could otherwise come back once the store is.
    """
    if not _ready(session):
        raise OmnigentError(
            "The compaction window can't be saved right now. Try again, or leave it blank.",
            code=ErrorCode.STORAGE_UNAVAILABLE,
        )
    windows = _windows_table(session)
    session.execute(
        delete(windows).where(
            windows.c.workspace_id == row.workspace_id,
            windows.c.scheduled_task_id == row.id,
        )
    )
    if tokens is not None:
        session.execute(
            insert(windows).values(
                workspace_id=row.workspace_id,
                scheduled_task_id=row.id,
                compact_window_tokens=tokens,
            )
        )
    _session_windows(session)[(row.workspace_id, row.id)] = tokens


def forget_compact_window(session: Session, row: SqlScheduledTask) -> None:
    """Delete the window of a task *session* is deleting, in the same transaction.

    An unavailable store is left alone, so a delete never fails on it; creating a
    task with that id later clears what it left.
    """
    if not _ready(session):
        return
    save_compact_window(session, row, None)

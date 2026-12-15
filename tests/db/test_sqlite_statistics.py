"""SQLite planner statistics keep the latest-message join keyed by its top-N rows."""

from __future__ import annotations

import asyncio
import re
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
import sqlalchemy as sa

from omnigent.db.sqlite_statistics import (
    refresh_sqlite_statistics,
    refresh_sqlite_statistics_periodically,
)
from omnigent.entities.conversation import MessageData, NewConversationItem
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore

_HAS_STAT1 = "SELECT count(*) FROM sqlite_master WHERE name = 'sqlite_stat1'"
# The analyzed plan seeks each ranked key; without statistics SQLite instead walks
# every item in the workspace and probes the ranked rows for each one.
_KEYED_ITEM_LOOKUP = re.compile(
    r"SEARCH (TABLE )?conversation_items USING (COVERING )?INDEX \w+ "
    r"\(.*conversation_id=\? .*position=\?\)"
)


def _seeded_store(tmp_path: Path) -> tuple[SqlAlchemyConversationStore, list[str]]:
    """Return a fresh, never-analyzed SQLite store with several chatty conversations."""
    store = SqlAlchemyConversationStore(f"sqlite:///{tmp_path / 'chat.db'}")
    conversation_ids = []
    for index in range(12):
        conversation = store.create_conversation(title=f"child {index}")
        store.append(
            conversation.id,
            [
                NewConversationItem(
                    type="message",
                    response_id=f"resp_{turn}",
                    data=MessageData(
                        role="assistant",
                        content=[{"type": "output_text", "text": f"turn {turn}"}],
                        agent="worker",
                    ),
                )
                for turn in range(40)
            ],
        )
        conversation_ids.append(conversation.id)
    return store, conversation_ids


def _latest_message_plans(
    store: SqlAlchemyConversationStore, conversation_ids: list[str]
) -> list[str]:
    """Run the child-preview read, then plan its statement on two pooled connections at once."""
    captured: list[tuple[str, object]] = []

    def record(_connection, _cursor, statement, parameters, *_args) -> None:
        if "row_number()" in statement:
            captured.append((statement, parameters))

    sa.event.listen(store._conv_engine, "before_cursor_execute", record)
    try:
        latest = store.list_latest_message_items_for_conversations(conversation_ids, 10)
    finally:
        sa.event.remove(store._conv_engine, "before_cursor_execute", record)
    assert all(len(items) == 10 for items in latest.values())
    (statement, parameters), *_ = captured
    with store._conv_engine.connect() as first, store._conv_engine.connect() as second:
        return [
            "\n".join(
                row[-1]
                for row in connection.exec_driver_sql(
                    "EXPLAIN QUERY PLAN " + statement, parameters
                ).all()
            )
            for connection in (first, second)
        ]


@pytest.mark.parametrize(
    "sqlite_version",
    [
        pytest.param(
            sqlite3.sqlite_version_info,
            id="optimize",
            marks=pytest.mark.skipif(
                sqlite3.sqlite_version_info < (3, 46, 0),
                reason="PRAGMA optimize=0x10002 checks every table from SQLite 3.46",
            ),
        ),
        pytest.param((3, 45, 1), id="analyze-before-3.46"),
    ],
)
def test_refresh_keys_the_latest_message_join_on_an_unanalyzed_database(
    tmp_path: Path, sqlite_version: tuple[int, int, int]
) -> None:
    store, conversation_ids = _seeded_store(tmp_path)
    with store._conv_engine.connect() as connection:
        assert connection.exec_driver_sql(_HAS_STAT1).scalar() == 0

    # Both pooled connections load the schema, and so the statistics, before the refresh.
    _latest_message_plans(store, conversation_ids)

    assert refresh_sqlite_statistics(store._conv_engine, sqlite_version=sqlite_version)

    with store._conv_engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT count(*) FROM sqlite_stat1").scalar() > 0
    for plan in _latest_message_plans(store, conversation_ids):
        assert _KEYED_ITEM_LOOKUP.search(plan), plan
    # Unchanged statistics leave the pooled connections open.
    assert refresh_sqlite_statistics(store._conv_engine, sqlite_version=sqlite_version) is False
    # SQLite before 3.32 cannot sample, so it never re-analyzes existing statistics.
    assert refresh_sqlite_statistics(store._conv_engine, sqlite_version=(3, 31, 1)) is False


def test_periodic_refresh_runs_now_and_skips_other_dialects(tmp_path: Path) -> None:
    store, _ = _seeded_store(tmp_path)
    # No connection is opened for a non-SQLite engine, so a bare dialect name suffices.
    postgres = cast(sa.Engine, SimpleNamespace(dialect=SimpleNamespace(name="postgresql")))
    delays: list[float] = []

    async def stop_after_first_pass(delay: float) -> None:
        delays.append(delay)
        raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(
            refresh_sqlite_statistics_periodically(
                lambda: [postgres, store._conv_engine],
                interval_seconds=60,
                sleep=stop_after_first_pass,
            )
        )

    assert delays == [60]
    with store._conv_engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT count(*) FROM sqlite_stat1").scalar() > 0
    assert refresh_sqlite_statistics(postgres) is False

"""Keep SQLite query-planner statistics current.

SQLite chooses join order and indexes from ``sqlite_stat1``, which only
``ANALYZE`` or ``PRAGMA optimize`` writes. Without it, joins against
``conversation_items`` can scan a whole workspace instead of seeking by key.
Other dialects maintain their own statistics, so these helpers skip them.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
import threading
from collections.abc import Awaitable, Callable, Sequence
from typing import Any
from weakref import WeakKeyDictionary

from sqlalchemy import Engine, event
from sqlalchemy.engine.interfaces import DBAPICursor
from sqlalchemy.exc import DisconnectionError

_logger = logging.getLogger(__name__)

# Rows sampled per index. SQLite recommends 100-1000; this keeps a refresh to
# tens of milliseconds on databases with hundreds of thousands of items.
SQLITE_ANALYSIS_LIMIT = 1000
# Before 3.32 SQLite ignores the limit, so it only analyzes a database without statistics.
_ANALYSIS_LIMIT_VERSION = (3, 32, 0)
# A pass gives up on a busy write lock quickly, so shutdown never waits long on it.
_REFRESH_BUSY_TIMEOUT_MS = 2000
# SQLite suggests running ``PRAGMA optimize`` periodically on long-lived connections.
SQLITE_STATISTICS_REFRESH_SECONDS = 60 * 60
# ``PRAGMA optimize=0x10002`` checks every table from 3.46.0; older releases
# only check tables the same connection has queried, so they need ``ANALYZE``.
_OPTIMIZE_CHECKS_ALL_TABLES_VERSION = (3, 46, 0)
_GENERATION_KEY = "omnigent_sqlite_statistics_generation"


class _StatisticsGeneration:
    """Counts the statistics changes an engine's connections must load."""

    def __init__(self) -> None:
        self.value = 0


_generations: WeakKeyDictionary[Engine, _StatisticsGeneration] = WeakKeyDictionary()
_generations_lock = threading.Lock()


def reload_statistics_on_change(engine: Engine) -> None:
    """
    Reopen a SQLite engine's pooled connections after its statistics change.

    A connection reads ``sqlite_stat1`` when it opens and keeps those statistics
    until it closes, so a refresh would not reach connections already in the pool.

    :param engine: A SQLite engine, before it hands out connections.
    """
    generation = _StatisticsGeneration()
    with _generations_lock:
        if engine in _generations:
            return
        _generations[engine] = generation

    def stamp(_dbapi_connection: Any, record: Any) -> None:
        record.info[_GENERATION_KEY] = generation.value

    def check(_dbapi_connection: Any, record: Any, _proxy: Any) -> None:
        if record.info.get(_GENERATION_KEY) != generation.value:
            # The pool replaces a connection that raises this on checkout.
            raise DisconnectionError("SQLite planner statistics changed")

    event.listen(engine, "connect", stamp)
    event.listen(engine, "checkout", check)


def _statistics_rows(cursor: DBAPICursor) -> list[Any] | None:
    """Return the rows of ``sqlite_stat1``, or ``None`` when it does not exist."""
    cursor.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'")
    if cursor.fetchone() is None:
        return None
    cursor.execute("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx")
    return list(cursor.fetchall())


def refresh_sqlite_statistics(
    engine: Engine, *, sqlite_version: tuple[int, int, int] | None = None
) -> bool:
    """
    Refresh the planner statistics of a SQLite database; skip other dialects.

    Runs ``PRAGMA optimize=0x10002``, which analyzes only tables whose statistics
    are missing or stale, or a sampled ``ANALYZE`` on SQLite before 3.46. When
    the statistics change, the engine's pooled connections reopen on their next
    checkout to load them.

    :param engine: Engine whose database to refresh, e.g. the shared ``chat.db`` engine.
    :param sqlite_version: SQLite library version, e.g. ``(3, 45, 1)``; defaults
        to the version of the engine's driver.
    :returns: Whether the statistics changed.
    """
    if engine.dialect.name != "sqlite":
        return False
    reload_statistics_on_change(engine)
    if sqlite_version is None:
        sqlite_version = getattr(engine.dialect.dbapi, "sqlite_version_info", None) or (
            sqlite3.sqlite_version_info
        )
    statement = (
        "PRAGMA optimize=0x10002"
        if sqlite_version >= _OPTIMIZE_CHECKS_ALL_TABLES_VERSION
        else "ANALYZE"
    )
    # A raw DBAPI connection keeps this maintenance out of statement listeners.
    connection = engine.raw_connection()
    try:
        cursor = connection.cursor()
        try:
            cursor.execute(f"PRAGMA busy_timeout={_REFRESH_BUSY_TIMEOUT_MS}")
            before = _statistics_rows(cursor)
            if before is not None and sqlite_version < _ANALYSIS_LIMIT_VERSION:
                return False
            cursor.execute(f"PRAGMA analysis_limit={SQLITE_ANALYSIS_LIMIT}")
            cursor.execute(statement)
            connection.commit()
            changed = _statistics_rows(cursor) != before
        finally:
            cursor.close()
    finally:
        # Discards this connection's busy timeout and analysis limit, even after a failure.
        connection.invalidate()
        connection.close()
    if changed:
        with _generations_lock:
            _generations[engine].value += 1
    return changed


async def refresh_sqlite_statistics_periodically(
    engines: Callable[[], Sequence[Engine]],
    *,
    interval_seconds: float = SQLITE_STATISTICS_REFRESH_SECONDS,
    sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
) -> None:
    """
    Refresh each SQLite engine's statistics now, then every ``interval_seconds``.

    Each refresh runs in a worker thread so the event loop stays responsive. A
    failure, such as another process holding the write lock past
    ``busy_timeout``, is logged and retried on the next pass.

    :param engines: Returns the engines to maintain on each pass, e.g.
        :func:`~omnigent.db.utils.cached_engines`; non-SQLite engines are skipped.
    :param interval_seconds: Seconds between passes, e.g. ``3600``.
    :param sleep: Awaits the delay between passes; tests substitute a fake.
    """
    while True:
        for engine in engines():
            if engine.dialect.name != "sqlite":
                continue
            try:
                await asyncio.to_thread(refresh_sqlite_statistics, engine)
            except Exception:
                _logger.warning(
                    "Could not refresh SQLite planner statistics for %s; retrying later",
                    engine.url.render_as_string(hide_password=True),
                    exc_info=True,
                )
        await sleep(interval_seconds)

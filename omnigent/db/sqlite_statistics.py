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
from collections.abc import Awaitable, Callable, Sequence

from sqlalchemy import Engine

_logger = logging.getLogger(__name__)

# Rows sampled per index. SQLite recommends 100-1000; this keeps a refresh to
# tens of milliseconds on databases with hundreds of thousands of items.
SQLITE_ANALYSIS_LIMIT = 1000
# SQLite suggests running ``PRAGMA optimize`` periodically on long-lived connections.
SQLITE_STATISTICS_REFRESH_SECONDS = 60 * 60
# ``PRAGMA optimize=0x10002`` checks every table from 3.46.0; older releases
# only check tables the same connection has queried, so they need ``ANALYZE``.
_OPTIMIZE_CHECKS_ALL_TABLES_VERSION = (3, 46, 0)


def refresh_sqlite_statistics(
    engine: Engine, *, sqlite_version: tuple[int, int, int] = sqlite3.sqlite_version_info
) -> bool:
    """
    Refresh the planner statistics of a SQLite database; skip other dialects.

    Runs ``PRAGMA optimize=0x10002``, which analyzes only tables whose statistics
    are missing or stale, or a sampled ``ANALYZE`` on SQLite before 3.46.

    :param engine: Engine whose database to refresh, e.g. the shared ``chat.db`` engine.
    :param sqlite_version: SQLite library version, e.g. ``(3, 45, 1)``.
    :returns: Whether the engine is SQLite and its statistics were refreshed.
    """
    if engine.dialect.name != "sqlite":
        return False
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
            cursor.execute(f"PRAGMA analysis_limit={SQLITE_ANALYSIS_LIMIT}")
            cursor.execute(statement)
            # The pooled connection goes back with SQLite's default limit.
            cursor.execute("PRAGMA analysis_limit=0")
        finally:
            cursor.close()
        connection.commit()
    finally:
        connection.close()
    return True


async def refresh_sqlite_statistics_periodically(
    engines: Sequence[Engine],
    *,
    interval_seconds: float = SQLITE_STATISTICS_REFRESH_SECONDS,
    sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
) -> None:
    """
    Refresh each SQLite engine's statistics now, then every ``interval_seconds``.

    Each refresh runs in a worker thread so the event loop stays responsive. A
    failure, such as another process holding the write lock past
    ``busy_timeout``, is logged and retried on the next pass.

    :param engines: Engines to maintain; non-SQLite engines are skipped.
    :param interval_seconds: Seconds between passes, e.g. ``3600``.
    :param sleep: Awaits the delay between passes; tests substitute a fake.
    """
    sqlite_engines = [engine for engine in engines if engine.dialect.name == "sqlite"]
    if not sqlite_engines:
        return
    while True:
        for engine in sqlite_engines:
            try:
                await asyncio.to_thread(refresh_sqlite_statistics, engine)
            except Exception:
                _logger.warning(
                    "Could not refresh SQLite planner statistics for %s; retrying later",
                    engine.url.render_as_string(hide_password=True),
                    exc_info=True,
                )
        await sleep(interval_seconds)

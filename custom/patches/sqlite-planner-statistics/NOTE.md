# sqlite-planner-statistics

Needs: none
Covers: ec04d9173254880e

The server keeps SQLite's query-planner statistics current. Omnigent never
ran `ANALYZE` or `PRAGMA optimize`, so a SQLite database had no
`sqlite_stat1`, and the child-session preview query drove its join from every
item in the workspace: `child_sessions` took 10-80 s on a database with about
340k items, under 0.2 s once analyzed. The server now runs
`PRAGMA optimize=0x10002` (a sampled `ANALYZE` before SQLite 3.46) on each
SQLite database it has open, at startup and hourly in a worker thread, and
reopens pooled connections when the statistics change.

- **Turn on:** on by default for SQLite databases; other dialects are skipped.
  Without the series, run `ANALYZE;` on the database once and restart the
  processes that use it.
- **Docs:** "Bounded queries and pagination" in
  [OLTP database best practices](../DATABASE_BEST_PRACTICES.md).
- **Upstream:** proposed from `fix/sqlite-planner-statistics`; upstream issue
  and pull request not opened yet. Fork issue:
  https://github.com/Desidero/omnigent/issues/159

## Must hold

- A SQLite database without `sqlite_stat1` gets statistics within moments of server startup, and the child-session preview query then seeks each ranked key instead of scanning the workspace.
- Connections already in the pool use the new statistics on their next checkout; unchanged statistics leave them open.
- A pass runs in a worker thread, waits at most 2 s for the write lock, and logs and retries a failure on the next pass; it never blocks startup or the event loop.
- The pass leaves no connection settings behind and runs no statements through SQLAlchemy statement listeners.
- PostgreSQL, CockroachDB and MySQL engines are never touched.

## Key code

- `omnigent/db/sqlite_statistics.py`: `refresh_sqlite_statistics`, `refresh_sqlite_statistics_periodically`, `reload_statistics_on_change`
- `omnigent/db/utils.py`: `cached_engines`, `_create_engine`
- `omnigent/server/app.py`: `_lifespan`

## Tests

- `tests/db/test_sqlite_statistics.py::test_refresh_keys_the_latest_message_join_on_an_unanalyzed_database`
- `tests/db/test_sqlite_statistics.py::test_periodic_refresh_runs_now_and_skips_other_dialects`

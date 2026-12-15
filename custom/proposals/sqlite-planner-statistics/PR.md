Title: fix(db): keep SQLite planner statistics current

## Related issue

Closes #TODO

## Summary

SQLite plans joins from `sqlite_stat1`, and Omnigent never wrote it: no `ANALYZE`, no `PRAGMA optimize`. On a database that was never analyzed, the child-session preview query (`_latest_message_items_query`) walks every item in the workspace and probes the ranked top-N rows for each one, so `child_sessions` took 10-80 s for 5-112 children on a database with ~340k items, and under 0.2 s once analyzed.

- **Refresh.** The server refreshes the statistics of every SQLite database it has open, at startup and then hourly, in a worker thread (`omnigent/db/sqlite_statistics.py`). It runs `PRAGMA optimize=0x10002`, which analyzes only tables whose statistics are missing or stale. Before SQLite 3.46, `optimize` only checks tables the same connection has queried, so it runs `ANALYZE` instead. Both run under `PRAGMA analysis_limit=1000`: tens of milliseconds on that database, same plan. SQLite before 3.32 cannot sample, so there it only analyzes a database without statistics.
- **Reload.** A connection reads `sqlite_stat1` only when it opens, so a refresh would not reach connections already in the pool. When a pass changes the statistics, each pooled connection reopens on its next checkout.
- **Safety.** The pass uses its own raw DBAPI connection and discards it afterwards, so it stays out of statement listeners and leaves no connection settings behind. It waits at most 2 s for the write lock; a failure, such as another process holding it, is logged and retried on the next pass. PostgreSQL, CockroachDB and MySQL engines are skipped.
- **Docs:** a bullet in `docs/DATABASE_BEST_PRACTICES.md` (Bounded queries and pagination).

Forcing the join order in this one query would need a SQLite-only `CROSS JOIN` construct, since SQLAlchemy has no portable `CROSS JOIN` with `ON`, and would leave other statistics-sensitive queries exposed; this fixes the statistics instead.

## Test Plan

- `tests/db/test_sqlite_statistics.py::test_refresh_keys_the_latest_message_join_on_an_unanalyzed_database`, for both the `optimize` and the pre-3.46 `ANALYZE` path: a never-analyzed store gets `sqlite_stat1`, and `EXPLAIN QUERY PLAN` of the statement `list_latest_message_items_for_conversations` sends seeks `conversation_items` by `(conversation_id, position)` on two pooled connections opened before the refresh. Without the refresh the plan is the workspace scan; without the reload, the second connection keeps it. The test records the statement with its own `before_cursor_execute` listener because `tests/_helpers/statements.recorded_statements` does not keep parameters.
- `tests/db/test_sqlite_statistics.py::test_periodic_refresh_runs_now_and_skips_other_dialects`.
- Ran `tests/server/test_app.py`, `tests/stores/test_conversation_store.py` and `tests/server/test_runner_query_budget.py` (which record statements across server startup).
- Measured on a synthetic 336k-item database: 47 children, unanalyzed query stopped after 3 min; after the refresh, 4 ms.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

N/A

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

On SQLite, the server keeps query-planner statistics current, so sub-agent session lists no longer take tens of seconds on large databases that were never analyzed.

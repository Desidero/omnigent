Title: child_sessions takes tens of seconds on a SQLite database that was never analyzed

### Description

Omnigent never runs `ANALYZE` or `PRAGMA optimize`, so a SQLite database has no `sqlite_stat1` unless someone analyzes it by hand. Without statistics, SQLite picks a bad join order for `_latest_message_items_query` (`omnigent/stores/conversation_store/sqlalchemy_store.py`), which backs `list_latest_message_items_for_conversations` and the child-session previews: the outer loop walks every `conversation_items` row in the workspace, and each row probes the ranked top-N subquery.

```
SEARCH conversation_items USING INDEX ix_conversation_items_conversation_id_position (workspace_id=?)
SCAN ranked_positions
```

After `ANALYZE`, the ranked keys drive the loop and each one is a point lookup:

```
SCAN ranked_positions
SEARCH conversation_items USING INDEX ix_conversation_items_conv_type_position (workspace_id=? AND conversation_id=? AND type=? AND position=?)
```

On a database with ~337k `conversation_items` rows across ~1,450 conversations (SQLite 3.55):

| Children | With `sqlite_stat1` | Without |
| --- | --- | --- |
| 5 | 0.005 s | 10.2 s |
| 47 | 0.063 s | 51.3 s |
| 112 | 0.157 s | 81.8 s |

`ANALYZE` on that database takes about 2 s; with `PRAGMA analysis_limit=1000` it takes tens of milliseconds and gives the same plan. PostgreSQL maintains its own statistics and is not affected.

A connection reads `sqlite_stat1` only when it opens, so a fix also has to reach connections already in the pool. I have a fix ready: the server runs `PRAGMA optimize=0x10002` (a sampled `ANALYZE` before SQLite 3.46) at startup and hourly in a worker thread, and reopens pooled connections when the statistics change.

Workaround: run `ANALYZE;` on the database once and restart the server.

### Steps to reproduce

1. Use a SQLite `chat.db` with a few hundred thousand `conversation_items` rows and a session with sub-agent children, and no statistics: `DROP TABLE IF EXISTS sqlite_stat1;`
2. Restart the server and call `GET /sessions/{parent_id}/child_sessions`.
3. Run `ANALYZE;` on the database, restart, and call it again.

### Version

`main` as of 2026-12-15 (the query dates from 2026-12-09)

### OS

Linux

### Harness

Not applicable

### Harness mode

Not applicable

### Platform or device

Linux

### Observed impact

Some users or sessions

### Authentication type

Not authentication-related

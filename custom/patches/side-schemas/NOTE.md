# side-schemas

Needs: none
Covers: eed8aae4406b2836

Infrastructure for other series, nothing a user sees: a feature outside the
main Alembic chain can keep its own tables as a side store, with its own
revisions and version table, in the schema `omx_<name>` on PostgreSQL and
CockroachDB and as `<name>_<table>` tables on SQLite and MySQL. The store
migrates itself on first use, after the main bootstrap; deleting a
conversation tells each registered store which conversations went, and a fork
that copied history tells each store that copies rows for forks. It adds no
tables of its own.

- **Turn on:** nothing to turn on; a series registers a store.
- **Docs:** [side stores](../extending/side_schemas.md).
- **Upstream:** not proposed; upstream adds tables through its own chain.

## Must hold

- Upgrade safety: a build without this series, or without a given store,
  starts and upgrades the main schema (server bootstrap, the CockroachDB
  bootstrap check, `omnigent debug db-upgrade`) against a database that holds
  side stores, including one at a revision newer than any build knows, and
  leaves their rows alone.
- The main `alembic_version` and the main chain's heads never change because
  of a side store.
- A side store at a revision this build doesn't know stops only that store,
  with an error naming the revision; the rest of the server runs.
- First use creates the store and upgrades it to head once; servers starting
  together migrate it once (lock on PostgreSQL and SQLite, retry on
  CockroachDB).
- Delete isolation: a side store's cleanup runs only after the conversation
  delete has committed. A cleanup that fails is logged, keeps the rows its
  committed batches had not deleted (each batch is its own transaction) and
  neither fails nor rolls back the delete; if the delete fails, no side rows
  are touched.
- Fork isolation: a store's fork copy runs once, in one transaction, only
  for a fork that copied history and only after the fork has committed, with
  the cut (the newest copied item's time, for a fork cut short) and whether
  the fork takes over the source's state as it does the journal. A copy that
  fails is logged and neither fails nor rolls back the fork.
- A store whose tables break the database guide's rules (foreign keys,
  auto-increment, JSON, enums, unbounded columns, unprefixed names) refuses
  to start.

## Key code

- `omnigent/db/side_schemas.py`: `SideStore`, `side_metadata`, `register_side_store`, `migration_schema`, `ensure_side_store`, `delete_conversation_rows`, `copy_forked_conversation_rows`, `ConversationFork`
- `omnigent/db/side_migrations/env.py`
- `omnigent/stores/conversation_store/sqlalchemy_store.py`: `delete_conversation`, `_fork_conversation_with_id`

## Tests

- `tests/db/test_migration_side_schemas.py`
- `tests/db/test_migration_side_schemas.py::test_a_fork_that_copies_history_gets_the_stores_copy`
- `tests/db/side_store_toy/__init__.py`

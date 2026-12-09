# space-store-sql

Needs: side-schemas, docker-entrypoint-spaces
Covers: c99b472f2a24e6f4

Spaces can be kept in the server's own database instead of a directory, so they
survive where the database is the only durable storage: a Databricks App's local
disk is lost on restart or redeploy. The store is the `spaces` side store (schema
`omx_spaces` on PostgreSQL), apart from the main migration chain; files are rows
keyed by directory and name, a file's JSON is cut into pieces under the 16 KiB
column limit, and the cross-process lock is a PostgreSQL advisory lock (a lock
file on SQLite); other databases are refused. A Databricks App uses it by
default; Docker and `omnigent server` keep the file store unless the config opts in.

- **Turn on:** `space_store: database` in the server config, with `spaces` in
  `OMNIGENT_FEATURES`; on Databricks Apps only the flag (a `space_location` or
  `space_store: files` there keeps files on local disk).
- **Docs:** [Spaces: database store](../../designs/SPACES.md#database-store),
  [Databricks Apps: Storage](../../deploy/databricks/README.md#storage),
  [Docker: Spaces](../../deploy/docker/README.md#spaces).
- **Upstream:** not proposed; it needs `side-schemas`, which upstream doesn't have.

## Must hold

- Every `SpaceStore`/`SpaceFiles` contract test passes on both stores: create-only files (a second create is `Conflict(already_exists)`), code-point ordered listings and pages, owner pages that a deletion doesn't move, writes after a space's deletion fail with `NotFound`, `delete_tree` removes a file or a whole directory at once.
- The tables live only in the `spaces` side store: the main `alembic_version` and main chain are unchanged, and nothing is created until the store is first used (a server with spaces off touches no table).
- No column value reaches 16 KiB: a file of up to `MAX_FILE_BYTES` is pieces of at most 16,000 bytes, written in its create's transaction; a missing piece reads as `CorruptData`.
- A deleted directory disappears in one transaction; what was under it is removed a bounded number of rows per call, and a deletion racing writes and renames leaves no rows behind.
- `exclusive` holds against other threads, stores and processes for its whole block however long it runs, and nests within a thread; on PostgreSQL it ends with its transaction.
- `mkdirs` racing a deletion of the directory it makes tries again instead of failing.
- Databases other than PostgreSQL and SQLite are refused before any table is created.
- A Databricks App passes the database store unless its config sets `space_location` or `space_store: files`; Docker and `omnigent server` keep the file store unless the config sets `space_store: database`; an unknown `space_store` stops the server.
- `storage_location` and logs never show the database password, in the authority or the query.
- `migrate-accounts-to-oidc` refuses a `--config` that selects the database store.

## Key code

- `omnigent/stores/space_store/sql.py`: `SqlSpaceStore`, `SqlSpaceFiles`, `SPACES_SIDE_STORE`, `_drain_trash`, `_exclusive`
- `omnigent/stores/space_store/sql_migrations/spaces0001_create_tables.py`
- `omnigent/cli.py`: `_space_store_kind`, `_create_space_store`, `_migration_space_location`
- `deploy/databricks/src/app.py`: `space_store`
- `deploy/docker/entrypoint.py`: `build_app`

## Tests

- `tests/stores/test_space_store_sql.py`
- `tests/server/routes/test_spaces_routes_sql.py`
- `tests/deploy/test_databricks_app_sandbox_config.py::test_space_store_defaults_to_the_database`
- `tests/deploy/test_docker_entrypoint_import.py::test_space_store_database_keeps_spaces_in_the_database`
- `tests/server/test_identity_migration.py::test_cli_refuses_a_config_that_keeps_spaces_in_the_database`

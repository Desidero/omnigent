# spaces-sql-to-volume

Needs: none
Covers: 2dd43f42ba763d7e

A Databricks App that kept spaces in its database (the `omx_spaces` tables of
the earlier database space store) serves them from the Unity Catalog volume
store on this base and no longer reads those tables. `omnigent debug
copy-spaces-to-volume` copies every live space (same ID, owner, registration,
name and creation time), its files and each user's own space files into the
volume, once: it only reads the tables, only adds to the volume (create-only,
nothing overwritten), and records each scope copied whole so later runs skip it.

- **Turn on:** run `omnigent debug copy-spaces-to-volume --app-env` once in the
  app's environment (or with `--database-url`, `--lakebase-endpoint` and
  `--volume-root` from a workstation); `--dry-run` only counts.
- **Docs:** [Databricks Apps: Moving spaces from the database store](../../deploy/databricks/README.md#moving-spaces-from-the-database-store), [Spaces: Extension points](../../designs/SPACES.md#extension-points),
  and the command's `--help`.
- **Upstream:** not proposed; it moves data out of a store upstream never had.

## Must hold

- The `omx_spaces` tables are only read, in read-only transactions; nothing is written to them.
- Spaces keep their ID, owner, owner registration, name and creation time, and show in their owner's list.
- Nothing in the volume is overwritten or deleted: a space or file already there is skipped.
- Deleted spaces, directories and files (unreachable from a scope's root) are not copied.
- A second run copies nothing and changes nothing; an interrupted run resumes.
- A scope copied whole is recorded under `.copied-from-database/`, so a later run never brings back what users deleted since.
- `--dry-run` writes nothing to the volume.
- `import_space` is a no-op returning `False` for an ID that exists.
- TODO(owner): a run on a real Databricks App copies with `--app-env` (Lakebase token, app SP permissions).

## Key code

- `omnigent/stores/space_store/sql_to_volume.py`: `copy_spaces_to_volume`, `_Source`, `_copy_scope`, `app_settings`, `create_source_engine`
- `omnigent/stores/space_store/databricks_volume.py`: `import_space`, `_publish`, `user_files_by_key`
- `omnigent/cli.py`: `debug_copy_spaces_to_volume`

## Tests

- `tests/stores/test_spaces_sql_to_volume.py`

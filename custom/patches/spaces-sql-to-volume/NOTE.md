# spaces-sql-to-volume

Needs: none
Covers: 14966a708e06820c

A Databricks App that kept spaces in its database (the `omx_spaces` tables of
the earlier database space store) serves them from the Unity Catalog volume
store on this base and no longer reads those tables. `omnigent debug
copy-spaces-to-volume` copies every live space (same ID, owner, registration,
name and creation time), its files and each user's own space files into the
volume, once: it only reads the tables, only adds to the volume (create-only,
nothing overwritten), and records each scope copied whole so later runs skip it.

- **Turn on:** run `omnigent debug copy-spaces-to-volume --app-env` once, offline (one
  process, the old app stopped, the upgraded app not serving yet), in the
  app's environment (or with `--database-url`, `--lakebase-endpoint` and
  `--volume-root` from a workstation); `--dry-run` only counts.
- **Docs:** [Databricks Apps: Moving spaces from the database store](../../deploy/databricks/README.md#moving-spaces-from-the-database-store), [Spaces: Extension points](../../designs/SPACES.md#extension-points),
  and the command's `--help`.
- **Upstream:** not proposed; it moves data out of a store upstream never had.

## Must hold

- The `omx_spaces` tables are only read, in read-only transactions; nothing is written to them. It is an offline migration: one process, old writers stopped, the upgraded app not serving (documented, not enforced).
- Spaces keep their ID, owner, owner registration, name and creation time, and show once in their owner's list, also after an import that stopped part-way (its marker is reused, newest segment probed first).
- Nothing in the volume is overwritten or deleted: a space or file already there is skipped; a directory where the source has a file, or a space ID held by another owner, is an error and nothing is copied into it.
- Imports of one space ID take turns (and turns with its deletion, which removes the owner marker inside that lock); a failed import removes nothing it wrote.
- Deleted spaces, directories and files (unreachable from a scope's root) are not copied; neither are the deleted-account cleanup's `cursors/`.
- A user scope whose files all sit at its root is copied.
- A second run copies nothing and changes nothing; an interrupted run resumes.
- A whole space or user scope deleted in the volume after its copy began (a user scope also if used again since, by its root generation), or a user scope deleted there before its copy began, is not brought back.
- A ledger marker counts only once it is a file; otherwise the scope is an error and stays for a retry.
- A volume-side failure is recorded per item and the run goes on (exit 1); a database read failure stops it.
- The command shows only the database's host and name.
- `--dry-run` writes nothing to the volume.
- TODO(owner): a run on a real Databricks App copies with `--app-env` (Lakebase token, app SP permissions).

## Key code

- `omnigent/stores/space_store/sql_to_volume.py`: `copy_spaces_to_volume`, `_Source`, `_copy_scope`, `_copy_space`, `_copy_user_scope`, `_Ledger`, `SourceError`, `app_settings`, `create_source_engine`
- `omnigent/stores/space_store/databricks_volume.py`: `import_space`, `_publish`, `_marker_segment`, `user_files_by_key`, `root_generation`, `root_exists`, `make_root`, `delete`
- `omnigent/cli.py`: `debug_copy_spaces_to_volume`
- `designs/SPACES.md`

## Tests

- `tests/stores/test_spaces_sql_to_volume.py`

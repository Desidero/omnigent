"""Copy spaces from an earlier database store into a :class:`DatabricksVolumeSpaceStore`.

Some deployments kept spaces in the server's database, in tables of their own: the schema
``omx_spaces`` on PostgreSQL (``spaces_*`` tables beside the main ones on SQLite). A
server that now keeps them in a Unity Catalog volume no longer reads those tables, so
:func:`copy_spaces_to_volume` copies them over once, keeping every space's ID, owner and
creation time. Nothing may write the tables while it runs.

The tables are only read. The volume is only added to: spaces and files go in create-only,
so a space or file already there is skipped, never overwritten. Under
``.copied-from-database/`` in the volume root a scope (a space, or one user's files) is
marked ``started`` once its first write is in and ``done`` once it is copied whole. A
later run skips a done scope, and a started one deleted in the volume since, so a whole
space or user scope deleted there is not brought back; neither is a user scope deleted
there before its copy began. Run it once, with no server serving the volume.

Layout read (the old store's): ``spaces_spaces`` holds one row per live space;
``spaces_entries`` the file tree, one row per file or directory keyed by its parent
directory's ID and name, with a space's root under a fixed parent and named by its ID, and
a user's root under another, named by the user's key; ``spaces_chunks`` a file's UTF-8
JSON in numbered pieces. A deleted space or directory has no row reachable from a root, so
a walk from the roots sees only live data.
"""

from __future__ import annotations

import contextlib
import logging
import os
import re
import threading
import time
from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Integer,
    LargeBinary,
    MetaData,
    String,
    Table,
    inspect,
    select,
)
from sqlalchemy.exc import SQLAlchemyError

from omnigent.db.db_models import Uuid16
from omnigent.stores.space_store import (
    Conflict,
    CorruptData,
    NotFound,
    Space,
    _decode_stored_json,
    _user_key,
    request_cleanup_state,
)

if TYPE_CHECKING:
    from sqlalchemy import Engine
    from sqlalchemy.engine import Connection

    from omnigent.stores.space_store.databricks_volume import DatabricksVolumeSpaceStore

_LOG = logging.getLogger(__name__)

SOURCE_SCHEMA = "omx_spaces"
# The fixed parents of the old store's scope roots.
_SPACES_ROOT = f"{1:032x}"
_USERS_ROOT = f"{2:032x}"
_USER_KEY = re.compile(r"[0-9a-f]{32}")
# Scope markers, beside the volume store's own folders.
LEDGER_DIR = ".copied-from-database"
_TABLES = ("spaces_spaces", "spaces_entries", "spaces_chunks")
# Lakebase tokens last about an hour; mint a new one well before.
_TOKEN_TTL_S = 50 * 60


class SourceMissing(Exception):
    """The database has no space tables to copy from."""


class SourceError(Exception):
    """Reading the database failed; the run stops, since every later read would too."""


@dataclass
class CopyReport:
    """What a run copied (or, in a dry run, would look at) and skipped."""

    dry_run: bool = False
    spaces_copied: int = 0
    spaces_skipped: int = 0
    user_scopes_copied: int = 0
    user_scopes_skipped: int = 0
    files_copied: int = 0
    files_skipped: int = 0
    directories: int = 0
    errors: list[str] = field(default_factory=list)


def _describe(error: BaseException) -> str:
    return f"{type(error).__name__}: {error}"


class _Source:
    """Read-only access to the old store's tables."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._schema = SOURCE_SCHEMA if engine.dialect.name == "postgresql" else None
        metadata = MetaData(schema=self._schema)
        self.spaces = Table(
            "spaces_spaces",
            metadata,
            Column("space_id", String),
            Column("owner_id", String),
            Column("owner_registration", String),
            Column("name", String),
            Column("created_at_us", BigInteger),
        )
        self.entries = Table(
            "spaces_entries",
            metadata,
            Column("parent_id", Uuid16()),
            Column("name", String),
            Column("entry_id", Uuid16()),
            Column("is_dir", Boolean),
            Column("size", Integer),
        )
        self.chunks = Table(
            "spaces_chunks",
            metadata,
            Column("file_id", Uuid16()),
            Column("seq", Integer),
            Column("data", LargeBinary),
        )

    def check(self) -> None:
        try:
            inspector = inspect(self._engine)
            missing = [t for t in _TABLES if not inspector.has_table(t, schema=self._schema)]
        except SQLAlchemyError as error:
            raise SourceError(_describe(error)) from error
        if missing:
            where = f"schema {self._schema}" if self._schema else "this database"
            raise SourceMissing(f"No space tables in {where} (missing {', '.join(missing)})")

    @contextlib.contextmanager
    def _connection(self) -> Iterator[Connection]:
        with self._engine.connect() as connection:
            if self._engine.dialect.name == "sqlite":
                connection.exec_driver_sql("PRAGMA query_only = ON")
                try:
                    yield connection
                finally:
                    connection.rollback()
                    connection.exec_driver_sql("PRAGMA query_only = OFF")
                return
            if self._engine.dialect.name == "postgresql":
                connection.exec_driver_sql("SET TRANSACTION READ ONLY")
            try:
                yield connection
            finally:
                connection.rollback()

    def _rows(self, statement: Any) -> list[Any]:
        try:
            with self._connection() as connection:
                return list(connection.execute(statement).all())
        except SQLAlchemyError as error:
            raise SourceError(_describe(error)) from error

    def live_spaces(self) -> list[Space]:
        rows = self._rows(
            select(self.spaces).order_by(self.spaces.c.created_at_us, self.spaces.c.space_id)
        )
        return [
            Space(
                id=row.space_id,
                owner_id=row.owner_id,
                name=row.name,
                created_at=row.created_at_us / 1_000_000,
                owner_registration=row.owner_registration,
            )
            for row in rows
        ]

    def roots(self, parent: str) -> dict[str, str]:
        """Scope root directories under a fixed parent: name to directory ID."""
        entries = self.entries.c
        rows = self._rows(
            select(entries.name, entries.entry_id)
            .where(entries.parent_id == parent, entries.is_dir.is_(True))
            .order_by(entries.name)
        )
        return {row.name: row.entry_id for row in rows}

    def children(self, directory_id: str) -> list[Any]:
        entries = self.entries.c
        return self._rows(
            select(entries.name, entries.entry_id, entries.is_dir, entries.size)
            .where(entries.parent_id == directory_id)
            .order_by(entries.name)
        )

    def read_file(self, file_id: str, size: int) -> dict:
        chunks = self.chunks.c
        rows = self._rows(
            select(chunks.data).where(chunks.file_id == file_id).order_by(chunks.seq)
        )
        raw = b"".join(bytes(row.data) for row in rows)
        if len(raw) != size:
            raise CorruptData("Space file is incomplete in the database")
        return _decode_stored_json(raw)


def _walk(
    source: _Source, root_id: str, skip: Collection[str] = ()
) -> tuple[list[str], list[tuple[str, str, int]]]:
    """The directories without subdirectories, and the files (path, ID, size), under a
    root, leaving out the top-level entries named in *skip*."""
    leaves: list[str] = []
    files: list[tuple[str, str, int]] = []
    stack: list[tuple[tuple[str, ...], str]] = [((), root_id)]
    while stack:
        path, directory_id = stack.pop()
        has_subdirectory = False
        for row in source.children(directory_id):
            if not path and row.name in skip:
                continue
            child = (*path, row.name)
            if row.is_dir:
                has_subdirectory = True
                stack.append((child, row.entry_id))
            else:
                files.append(("/".join(child), row.entry_id, row.size))
        if path and not has_subdirectory:
            leaves.append("/".join(path))
    return sorted(leaves), sorted(files)


def _holds_file(target: Any, path: str) -> bool:
    """Whether the target's entry at *path* is a readable file, not a directory."""
    try:
        target.read_json(path)
    except Exception:  # noqa: BLE001 — anything but a readable file counts as in the way
        return False
    return True


def _copy_scope(
    source: _Source,
    target: Any,
    root_id: str,
    report: CopyReport,
    label: str,
    *,
    dry_run: bool,
    gone: Callable[[], bool],
    skip: Collection[str] = (),
) -> bool:
    """Copy one scope's tree; whether everything is now in the target (or the target
    scope was deleted meanwhile, so nothing more belongs there).

    A failure on the volume side is recorded and the copy goes on; a failure reading the
    database (:class:`SourceError`) stops the run.
    """
    leaves, files = _walk(source, root_id, skip)
    if dry_run:
        report.directories += len(leaves)
        report.files_copied += len(files)
        return True
    complete = True
    # mkdirs makes each missing ancestor too, so the leaves give every directory.
    for path in leaves:
        try:
            target.mkdirs(path)
            report.directories += 1
        except SourceError:
            raise
        except NotFound as error:
            if gone():
                return True
            report.errors.append(f"{label}: directory {path}: {_describe(error)}")
            complete = False
        except Exception as error:  # noqa: BLE001 — recorded; the run goes on
            report.errors.append(f"{label}: directory {path}: {_describe(error)}")
            complete = False
    for path, file_id, size in files:
        try:
            target.create_json(path, source.read_file(file_id, size))
            report.files_copied += 1
        except SourceError:
            raise
        except Conflict as error:
            if error.reason == "already_exists" and _holds_file(target, path):
                report.files_skipped += 1
                continue
            report.errors.append(f"{label}: {path}: {_describe(error)}")
            complete = False
        except NotFound as error:
            if gone():
                return True
            report.errors.append(f"{label}: {path}: {_describe(error)}")
            complete = False
        except Exception as error:  # noqa: BLE001 — recorded; the run goes on
            report.errors.append(f"{label}: {path}: {_describe(error)}")
            complete = False
    return complete


class _Ledger:
    """Marker files ``<state>/<kind>/<name>`` under :data:`LEDGER_DIR`; a user scope's
    ``started`` marker holds its root generation then."""

    def __init__(self, store: DatabricksVolumeSpaceStore, *, dry_run: bool) -> None:
        self._store = store
        self._dry_run = dry_run

    def _path(self, state: str, kind: str, name: str) -> str:
        return self._store._join(LEDGER_DIR, state, kind, name)

    def has(self, state: str, kind: str, name: str) -> bool:
        return self._store._file_exists(self._path(state, kind, name))

    def read(self, state: str, kind: str, name: str) -> bytes | None:
        return self._store._try_download(self._path(state, kind, name))

    def mark(self, state: str, kind: str, name: str, content: bytes = b"") -> None:
        if self._dry_run:
            return
        path = self._path(state, kind, name)
        # False also for a directory in the way: only a marker file counts.
        if not self._store._upload_create_only(path, content) and not self._store._file_exists(
            path
        ):
            raise RuntimeError(f"Could not write the copy marker {state}/{kind}/{name}")


def _generation_tag(generation: int | None) -> bytes:
    return f"g{generation or 0}".encode()


def _copy_space(
    source: _Source,
    store: DatabricksVolumeSpaceStore,
    ledger: _Ledger,
    space: Space,
    root: str | None,
    report: CopyReport,
) -> None:
    label = f"space {space.id}"
    if ledger.has("done", "spaces", space.id):
        report.spaces_skipped += 1
        return
    if ledger.has("started", "spaces", space.id) and store.get(space.id) is None:
        # Copied in part, then deleted in the volume: it stays deleted.
        ledger.mark("done", "spaces", space.id)
        report.spaces_skipped += 1
        return
    if report.dry_run:
        existing = store.get(space.id)
        if existing is not None and (existing.owner_id, existing.owner_registration) != (
            space.owner_id,
            space.owner_registration,
        ):
            raise Conflict("A space with this ID has another owner", reason="owner_mismatch")
        if existing is None:
            report.spaces_copied += 1
        else:
            report.spaces_skipped += 1
    elif store.import_space(space):
        report.spaces_copied += 1
    else:
        report.spaces_skipped += 1
    ledger.mark("started", "spaces", space.id)
    complete = root is None or _copy_scope(
        source,
        store.space_files(space.id),
        root,
        report,
        label,
        dry_run=report.dry_run,
        gone=lambda: store.get(space.id) is None,
    )
    if complete:
        ledger.mark("done", "spaces", space.id)
        if not report.dry_run:
            _LOG.info("Copied %s", label)


def _copy_user_scope(
    source: _Source,
    store: DatabricksVolumeSpaceStore,
    ledger: _Ledger,
    key: str,
    root: str,
    report: CopyReport,
    *,
    skip: Collection[str],
) -> None:
    label = f"user scope {key}"
    if _USER_KEY.fullmatch(key) is None:
        report.errors.append(f"{label}: not a user key")
        return
    if ledger.has("done", "users", key):
        report.user_scopes_skipped += 1
        return
    files: Any = store.user_files_by_key(key)
    generation = files.root_generation()
    started = ledger.read("started", "users", key)
    if started is None:
        # A root generation means the scope was deleted in the volume (its account,
        # say) before its copy began.
        deleted = generation is not None
    else:
        # Deleted since its copy began, whether or not it was made again since.
        deleted = started != _generation_tag(generation) or not files.root_exists()
    if deleted:
        ledger.mark("done", "users", key)
        report.user_scopes_skipped += 1
        return
    if not report.dry_run:
        # Files may sit at the root alone, and a file needs its directory.
        files.make_root()
    ledger.mark("started", "users", key, _generation_tag(generation))
    complete = _copy_scope(
        source,
        files,
        root,
        report,
        label,
        dry_run=report.dry_run,
        gone=lambda: not files.root_exists(),
        skip=skip,
    )
    if complete:
        report.user_scopes_copied += 1
        ledger.mark("done", "users", key)
        if not report.dry_run:
            _LOG.info("Copied %s", label)


def _cleanup_scope_key() -> str:
    """The user key of the queue of deleted accounts whose spaces are being removed."""
    from omnigent.spaces.accounts import _CLEANUP_REGISTRATION, _CLEANUP_SCOPE

    return _user_key(_CLEANUP_SCOPE, _CLEANUP_REGISTRATION)


def copy_spaces_to_volume(
    engine: Engine, store: DatabricksVolumeSpaceStore, *, dry_run: bool = False
) -> CopyReport:
    """Copy every live space and user scope from the old store's tables into *store*.

    :param engine: The database holding the old tables; only read.
    :param store: The volume store to add them to.
    :param dry_run: Only count what scopes not yet copied hold: write nothing.
    :returns: The counts, with an entry in ``errors`` per item that was not copied.
    :raises SourceMissing: When the database has no space tables.
    :raises SourceError: When reading the database fails.
    """
    source = _Source(engine)
    source.check()
    report = CopyReport(dry_run=dry_run)
    ledger = _Ledger(store, dry_run=dry_run)
    # Marked as drained: a write never clears a retired tree here; the app's cleanup does.
    token = request_cleanup_state.set({"drained": True})
    try:
        space_roots = source.roots(_SPACES_ROOT)
        for space in source.live_spaces():
            try:
                _copy_space(source, store, ledger, space, space_roots.get(space.id), report)
            except SourceError:
                raise
            except Exception as error:  # noqa: BLE001 — recorded; the run goes on
                report.errors.append(f"space {space.id}: {_describe(error)}")
        # The deleted-account cleanup's progress cursors are in the old store's form; the
        # pending work restarts from the beginning instead.
        cleanup_key = _cleanup_scope_key()
        for key, root in source.roots(_USERS_ROOT).items():
            try:
                _copy_user_scope(
                    source,
                    store,
                    ledger,
                    key,
                    root,
                    report,
                    skip=("cursors",) if key == cleanup_key else (),
                )
            except SourceError:
                raise
            except Exception as error:  # noqa: BLE001 — recorded; the run goes on
                report.errors.append(f"user scope {key}: {_describe(error)}")
    finally:
        request_cleanup_state.reset(token)
    return report


@dataclass(frozen=True)
class AppSettings:
    """Where a Databricks App keeps its database and spaces, from its environment."""

    database_url: str
    lakebase_endpoint: str | None
    volume_root: str


def app_settings(environ: Mapping[str, str] | None = None) -> AppSettings:
    """The database and volume root a Databricks App of this server uses.

    Reads the variables the app's runtime sets (``PGHOST``, ``PGUSER``, ``PGDATABASE``,
    ``PGPORT``, ``PGSSLMODE``, ``AP_LAKEBASE_ENDPOINT``, ``AP_ARTIFACT_VOLUME_PATH``) and
    builds them as ``deploy/databricks/src/app.py`` does.

    :raises KeyError: For a required variable that is not set.
    """
    env = os.environ if environ is None else environ
    port = env.get("PGPORT", "5432")
    sslmode = env.get("PGSSLMODE", "require")
    return AppSettings(
        database_url=(
            f"postgresql+psycopg://{env['PGUSER']}@{env['PGHOST']}:{port}/"
            f"{env['PGDATABASE']}?sslmode={sslmode}"
        ),
        lakebase_endpoint=env.get("AP_LAKEBASE_ENDPOINT") or None,
        volume_root=f"dbfs:{env['AP_ARTIFACT_VOLUME_PATH']}/spaces",
    )


def create_source_engine(
    database_url: str, *, lakebase_endpoint: str | None = None, workspace_client: Any = None
) -> Engine:
    """An engine for the copy: it reads the old tables and holds the volume store's locks.

    :param lakebase_endpoint: Mint a Lakebase token with *workspace_client* for each new
        connection (cached for 50 minutes) instead of a password in the URL.
    """
    from sqlalchemy import create_engine, event

    engine = create_engine(database_url, pool_pre_ping=True, pool_recycle=300)
    if lakebase_endpoint:
        token: dict[str, Any] = {}
        lock = threading.Lock()

        @event.listens_for(engine, "do_connect")
        def _password(_dialect: Any, _record: Any, _args: Any, params: dict) -> None:
            with lock:
                if token.get("expires", 0.0) <= time.monotonic():
                    credential = workspace_client.postgres.generate_database_credential(
                        endpoint=lakebase_endpoint
                    )
                    if not credential.token:
                        raise RuntimeError("Lakebase returned a credential without a token")
                    token.update(value=credential.token, expires=time.monotonic() + _TOKEN_TTL_S)
                params["password"] = token["value"]

    return engine

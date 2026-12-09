"""Database implementation of :class:`~omnigent.stores.space_store.SpaceStore`.

Spaces kept in the server's own database, for a deployment whose only durable storage is
its database (a Databricks App's local disk does not survive a redeploy). The tables are
the ``spaces`` side store (``docs/extending/side_schemas.md``): the schema ``omx_spaces``
on PostgreSQL, ``spaces_*`` tables on SQLite, outside the main migration chain. Other
databases are refused. Tables:

- ``spaces_spaces``: one row per space; ``ix_spaces_spaces_owner`` pages an owner's spaces
  in creation order.
- ``spaces_entries``: the file tree, one row per file or directory keyed by its parent
  directory's ID and its name. A directory's row holds the random ID its children use, so a
  scope's root is a directory under a fixed parent: a space's named by the space ID, a
  user's by the key the file store uses.
- ``spaces_chunks``: a file's JSON, UTF-8, in numbered pieces of at most
  :data:`CHUNK_BYTES`, so no column value reaches 16 KiB.
- ``spaces_trash``: directories a deletion detached. Deleting removes one row, so the
  whole tree disappears at once; what was under it goes a bounded number of rows per step.

A path is resolved in one statement that joins its directories from the scope's root.
Writes take a share lock on that chain (PostgreSQL ``FOR SHARE``; SQLite serializes
writers), so a deletion of any directory on it waits for the write and a write after it
finds the path gone.

:meth:`SpaceFiles.exclusive` holds a lock for exactly as long as its block runs: on
PostgreSQL a transaction-scoped advisory lock in a transaction kept open for the block, on
SQLite a lock file beside the database, as the file store's locks are.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import math
import re
import threading
import time
import uuid
from collections.abc import Iterable, Iterator, Sequence
from itertools import batched
from pathlib import Path
from typing import Any

from filelock import FileLock, Timeout
from sqlalchemy import (
    BigInteger,
    Boolean,
    Index,
    Integer,
    LargeBinary,
    String,
    and_,
    delete,
    insert,
    literal,
    select,
    text,
    tuple_,
    update,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError, IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, aliased, mapped_column
from sqlalchemy.orm import join as orm_join

from omnigent.db.db_models import Uuid16
from omnigent.db.side_schemas import SideStore, register_side_store, side_metadata
from omnigent.db.utils import (
    NamedManagedSessionMaker,
    make_named_managed_session_maker,
    run_write_transaction,
)
from omnigent.stores.space_store import (
    MAX_FILE_BYTES,
    MAX_OWNED_PAGE_SIZE,
    MAX_SPACE_NAME_CHARS,
    SPACE_ID_PATTERN,
    CapacityExceeded,
    Conflict,
    CorruptData,
    InvalidInput,
    NotFound,
    Space,
    SpaceFiles,
    SpaceStore,
    validate_relative_path,
)
from omnigent.stores.space_store.local import _encode, _reject_nonfinite, _user_key

_logger = logging.getLogger(__name__)

# The largest piece of a file one row holds; below the 16 KiB a column value may reach.
CHUNK_BYTES = 16_000
# A file's most pieces, from the largest file a space keeps.
_MAX_CHUNKS = math.ceil(MAX_FILE_BYTES / CHUNK_BYTES)
MAX_NAME_CHARS = 255
MAX_PATH_DEPTH = 32
_MAX_USER_ID_CHARS = 1024
_MAX_REGISTRATION_CHARS = 255
# The most names list_paths returns before it refuses: a record directory holds its first
# 1,000 revisions and up to 10,000 segment directories.
MAX_LISTING = 20_000
# Rows (entries plus file pieces) one cleanup call removes from the trash.
TRASH_ROWS_PER_CALL = 2000
# Rows one cleanup transaction removes.
_TRASH_ROWS_PER_TRANSACTION = 500
_TRASH_DIRS_PER_TRANSACTION = 8
_GET_MANY_BATCH = 500
# How long exclusive() waits for a lock another holder has, as the file store does.
EXCLUSIVE_WAIT_S = 5.0
_LOCK_POLL_S = 0.05
# Lock files beside a SQLite database; two names in one stripe just wait for each other.
_LOCK_STRIPES = 1024
# How often _make_dir tries again when a directory it found or made is deleted meanwhile.
_MKDIR_ATTEMPTS = 5
_QUERY_NAME_PREFIX = "omnigent.space_store"
_SQLITE_FAMILY = frozenset({"sqlite"})
_SUPPORTED_BACKENDS = frozenset({"postgresql", "sqlite"})

# The fixed parents of each scope's root directory.
_SPACES_ROOT = f"{1:032x}"
_USERS_ROOT = f"{2:032x}"
_OWNER_CURSOR = re.compile(rf"([0-9]{{1,19}})\.({SPACE_ID_PATTERN.pattern})")
# The locks each thread holds, per store, with how deeply.
_HELD_LOCKS = threading.local()


def _name_type(length: int) -> String:
    """A name column that sorts and compares by code point, as the file store's names do."""
    return String(length).with_variant(String(length, collation="C"), "postgresql")


class _SpacesBase(DeclarativeBase):
    metadata = side_metadata("spaces")


class SqlSpace(_SpacesBase):
    """One space's metadata."""

    __tablename__ = "spaces_spaces"

    space_id: Mapped[str] = mapped_column(_name_type(64), primary_key=True)
    # _user_key of the owner and their registration.
    owner_key: Mapped[str] = mapped_column(_name_type(32), nullable=False)
    owner_id: Mapped[str] = mapped_column(String(_MAX_USER_ID_CHARS), nullable=False)
    owner_registration: Mapped[str | None] = mapped_column(
        String(_MAX_REGISTRATION_CHARS), nullable=True
    )
    name: Mapped[str] = mapped_column(String(MAX_SPACE_NAME_CHARS), nullable=False)
    # Microseconds since the epoch.
    created_at_us: Mapped[int] = mapped_column(BigInteger, nullable=False)

    __table_args__ = (Index("ix_spaces_spaces_owner", "owner_key", "created_at_us", "space_id"),)


class SqlSpaceEntry(_SpacesBase):
    """A file or directory, under its parent directory's ID."""

    __tablename__ = "spaces_entries"

    parent_id: Mapped[str] = mapped_column(Uuid16(), primary_key=True)
    name: Mapped[str] = mapped_column(_name_type(MAX_NAME_CHARS), primary_key=True)
    # A directory's children's parent_id; a file's pieces' file_id.
    entry_id: Mapped[str] = mapped_column(Uuid16(), nullable=False)
    is_dir: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # A file's length in bytes; 0 for a directory.
    size: Mapped[int] = mapped_column(Integer, nullable=False)


class SqlSpaceChunk(_SpacesBase):
    """One piece of a file's UTF-8 JSON."""

    __tablename__ = "spaces_chunks"

    file_id: Mapped[str] = mapped_column(Uuid16(), primary_key=True)
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    data: Mapped[bytes] = mapped_column(LargeBinary(CHUNK_BYTES), nullable=False)


class SqlSpaceTrash(_SpacesBase):
    """A detached directory whose contents are still to be removed."""

    __tablename__ = "spaces_trash"

    dir_id: Mapped[str] = mapped_column(Uuid16(), primary_key=True)


SPACES_SIDE_STORE = register_side_store(
    SideStore("spaces", _SpacesBase.metadata, Path(__file__).parent / "sql_migrations")
)


def _now_us() -> int:
    return time.time_ns() // 1000


def _decode(raw: bytes) -> dict:
    if len(raw) > MAX_FILE_BYTES:
        raise CorruptData("Space file exceeds its size limit")
    try:
        value = json.loads(raw, parse_constant=_reject_nonfinite)
    except (ValueError, UnicodeDecodeError, RecursionError) as exc:
        raise CorruptData("Space file is not valid JSON") from exc
    if not isinstance(value, dict):
        raise CorruptData("Space file must hold a JSON object")
    return value


def _parts(path: str) -> tuple[str, ...]:
    parts = validate_relative_path(path)
    if len(parts) > MAX_PATH_DEPTH or any(len(part) > MAX_NAME_CHARS for part in parts):
        raise InvalidInput("Space file path is too long")
    return parts


def _display_location(database_uri: str) -> str:
    """The database URI without its password or query, which can carry credentials too,
    for logs and ``storage_location``."""
    try:
        url = make_url(database_uri)
    except ArgumentError:
        return "database"
    shown = URL.create(
        url.drivername, username=url.username, host=url.host, port=url.port, database=url.database
    )
    return shown.render_as_string(hide_password=False)


class SqlSpaceFiles(SpaceFiles):
    """Create-only JSON files under one root directory of :class:`SqlSpaceStore`."""

    supports_delete = True

    def __init__(
        self, store: SqlSpaceStore, root_parent: str, root_name: str, *, create_root: bool
    ) -> None:
        """
        :param store: The store whose tables hold the files.
        :param root_parent: The fixed parent of the scope's root directory.
        :param root_name: The root's name: a space ID or a user key.
        :param create_root: Create the root on :meth:`mkdirs`, as for a user's scope.
            ``False`` for a space's scope, which exists while the space does.
        """
        self._store = store
        self._root_parent = root_parent
        self._root_name = root_name
        self._create_root = create_root

    # ── Path resolution ───────────────────────────────

    def _walk(self, segments: Sequence[str]) -> tuple[list[Any], Any, list[Any]]:
        """Aliases of the root and each segment's entry, their join, and the root's filter."""
        root = aliased(SqlSpaceEntry, name="e0")
        aliases = [root]
        joined: Any = root
        for index, segment in enumerate(segments, 1):
            child = aliased(SqlSpaceEntry, name=f"e{index}")
            joined = orm_join(
                joined,
                child,
                and_(child.parent_id == aliases[-1].entry_id, child.name == segment),
            )
            aliases.append(child)
        where = [root.parent_id == self._root_parent, root.name == self._root_name]
        return aliases, joined, where

    def _locate_dir(self, session: Session, segments: Sequence[str], *, lock: bool) -> str | None:
        """The ID of the directory at *segments* (the root for none), or ``None``.

        :param lock: Share-lock every directory on the way, so none is deleted before the
            caller's transaction ends.
        """
        aliases, joined, where = self._walk(segments)
        statement = (
            select(aliases[-1].entry_id)
            .select_from(joined)
            .where(*where, *(alias.is_dir.is_(True) for alias in aliases))
        )
        if lock:
            statement = statement.with_for_update(read=True)
        return session.execute(statement).scalar_one_or_none()

    def _missing(self, session: Session, segments: Sequence[str]) -> NotFound:
        """The error for a directory that isn't there: the scope's, or the directory's."""
        if segments and self._locate_dir(session, (), lock=False) is not None:
            return NotFound("Space directory not found")
        if self._create_root:
            return NotFound("Space directory not found")
        return NotFound("Space not found")

    # ── SpaceFiles ────────────────────────────────────

    def read_json(self, path: str) -> dict:
        parts = _parts(path)
        aliases, joined, where = self._walk(parts)
        leaf = aliases[-1]
        statement = (
            select(leaf.is_dir, leaf.size, SqlSpaceChunk.data)
            .select_from(
                orm_join(
                    joined, SqlSpaceChunk, SqlSpaceChunk.file_id == leaf.entry_id, isouter=True
                )
            )
            .where(*where, *(alias.is_dir.is_(True) for alias in aliases[:-1]))
            .order_by(SqlSpaceChunk.seq)
            .limit(_MAX_CHUNKS + 1)
        )
        with self._store._reads("read_json") as session:
            rows = session.execute(statement).all()
        if not rows:
            raise NotFound("Space file not found")
        if rows[0].is_dir:
            raise CorruptData("Expected a space file, found a directory")
        raw = b"".join(bytes(row.data) for row in rows if row.data is not None)
        if len(raw) != rows[0].size:
            raise CorruptData("Space file is incomplete")
        return _decode(raw)

    def create_json(self, path: str, value: dict) -> None:
        parts = _parts(path)
        encoded = _encode(value)
        file_id = uuid.uuid4().hex

        def write(session: Session) -> None:
            parent = self._locate_dir(session, parts[:-1], lock=True)
            if parent is None:
                raise self._missing(session, parts[:-1])
            try:
                session.execute(
                    insert(SqlSpaceEntry).values(
                        parent_id=parent,
                        name=parts[-1],
                        entry_id=file_id,
                        is_dir=False,
                        size=len(encoded),
                    )
                )
            except IntegrityError:
                raise Conflict("Space file already exists", reason="already_exists") from None
            session.execute(
                insert(SqlSpaceChunk),
                [
                    {"file_id": file_id, "seq": seq, "data": encoded[start : start + CHUNK_BYTES]}
                    for seq, start in enumerate(range(0, len(encoded), CHUNK_BYTES))
                ],
            )

        run_write_transaction(self._store._writes, "create_json", write)

    def _make_dir(self, session: Session, parent: str, name: str) -> str:
        """The directory *name* under *parent*, created if missing; share-locked."""
        statement = (
            select(SqlSpaceEntry.entry_id, SqlSpaceEntry.is_dir)
            .where(SqlSpaceEntry.parent_id == parent, SqlSpaceEntry.name == name)
            .with_for_update(read=True)
        )
        for _ in range(_MKDIR_ATTEMPTS):
            found = session.execute(statement).first()
            if found is None:
                self._store._insert_ignore(
                    session,
                    SqlSpaceEntry,
                    {
                        "parent_id": parent,
                        "name": name,
                        "entry_id": uuid.uuid4().hex,
                        "is_dir": True,
                        "size": 0,
                    },
                )
                # Another writer may have made it first and a deletion removed it since.
                found = session.execute(statement).first()
            if found is not None:
                if not found.is_dir:
                    raise InvalidInput("A space file is in the way of that directory")
                return found.entry_id
        raise Conflict("The space directory keeps changing; try again", reason="busy")

    def mkdirs(self, path: str) -> None:
        parts = _parts(path)

        def write(session: Session) -> None:
            if self._locate_dir(session, parts, lock=True) is not None:
                return
            current = self._locate_dir(session, (), lock=True)
            if current is None:
                if not self._create_root:
                    raise NotFound("Space not found")
                current = self._make_dir(session, self._root_parent, self._root_name)
            for part in parts:
                current = self._make_dir(session, current, part)

        run_write_transaction(self._store._writes, "mkdirs", write)

    def _children(self, path: str, *, after: str | None, limit: int) -> list[str]:
        parts = _parts(path)
        aliases, joined, where = self._walk(parts)
        directory = aliases[-1]
        child = aliased(SqlSpaceEntry, name="child")
        condition = child.parent_id == directory.entry_id
        if after is not None:
            condition = and_(condition, child.name > after)
        statement = (
            select(directory.entry_id, child.name)
            .select_from(orm_join(joined, child, condition, isouter=True))
            .where(*where, *(alias.is_dir.is_(True) for alias in aliases))
            .order_by(child.name)
            .limit(limit)
        )
        with self._store._reads("list_children") as session:
            rows = session.execute(statement).all()
        if not rows:
            raise NotFound("Space directory not found")
        return [row.name for row in rows if row.name is not None]

    def list_paths(self, path: str) -> list[str]:
        names = self._children(path, after=None, limit=MAX_LISTING + 1)
        if len(names) > MAX_LISTING:
            raise CapacityExceeded("Space directory has too many entries to list")
        return names

    def list_page(self, path: str, *, after: str | None, limit: int) -> tuple[list[str], bool]:
        names = self._children(path, after=after, limit=limit + 1)
        return names[:limit], len(names) > limit

    def delete_tree(self, path: str) -> None:
        parts = _parts(path)

        def write(session: Session) -> bool:
            parent = self._locate_dir(session, parts[:-1], lock=True)
            if parent is None:
                return False
            return self._store._detach(session, parent, parts[-1])

        if run_write_transaction(self._store._writes, "delete_tree", write):
            self._store._drain_trash()

    @contextlib.contextmanager
    def exclusive(self, name: str) -> Iterator[bool]:
        scope = json.dumps([self._root_parent, self._root_name, name], ensure_ascii=False)
        with self._store._exclusive(hashlib.sha256(scope.encode()).hexdigest()) as held:
            yield held


class SqlSpaceStore(SpaceStore):
    """Spaces in the server's database (see module docstring)."""

    def __init__(self, database_uri: str, *, maintain: bool = True) -> None:
        """
        :param database_uri: The server's main database, as the other stores take it,
            e.g. ``"postgresql+psycopg://omnigent@db:5432/omnigent"``. Its tables are
            created on first use.
        :param maintain: Remove a bounded part of the trash on first use. ``False`` for a
            server with spaces off: nothing is read or written until something is.
        """
        super().__init__(_display_location(database_uri))
        self._database_uri = database_uri
        self._maintain = maintain
        self._init_lock = threading.Lock()
        self._makers: tuple[NamedManagedSessionMaker, ...] | None = None
        self._dialect = ""

    # ── Sessions, locks and the trash ─────────────────

    def _sessions(self) -> tuple[NamedManagedSessionMaker, ...]:
        if self._makers is None:
            with self._init_lock:
                if self._makers is None:
                    backend = make_url(self._database_uri).get_backend_name()
                    if backend not in _SUPPORTED_BACKENDS:
                        raise RuntimeError(
                            "The database space store supports PostgreSQL and SQLite, not "
                            f"{backend}; use the file store (space_store: files) instead"
                        )
                    reads = SPACES_SIDE_STORE.session_maker(
                        self._database_uri, query_name_prefix=_QUERY_NAME_PREFIX
                    )
                    writes = SPACES_SIDE_STORE.session_maker(
                        self._database_uri, query_name_prefix=_QUERY_NAME_PREFIX, immediate=True
                    )
                    # A lock's transaction stays open while its holder works, so it must
                    # never be a shared read session.
                    locks = make_named_managed_session_maker(
                        writes.engine,
                        query_name_prefix=_QUERY_NAME_PREFIX,
                        reuse_shared_reads=False,
                    )
                    self._dialect = writes.engine.dialect.name
                    self._makers = (reads, writes, locks)
                    if self._maintain:
                        try:
                            self._drain_trash()
                        except Exception:
                            _logger.warning("Space trash cleanup failed", exc_info=True)
        return self._makers

    @property
    def _reads(self) -> NamedManagedSessionMaker:
        return self._sessions()[0]

    @property
    def _writes(self) -> NamedManagedSessionMaker:
        return self._sessions()[1]

    @property
    def _advisory_locks(self) -> bool:
        self._sessions()
        return self._dialect == "postgresql"

    def _insert_ignore(self, session: Session, model: Any, values: dict[str, Any]) -> None:
        """Insert a row unless one with its key exists."""
        if self._dialect in _SQLITE_FAMILY:
            statement: Any = sqlite_insert(model).values(**values).on_conflict_do_nothing()
        else:
            statement = pg_insert(model).values(**values).on_conflict_do_nothing()
        session.execute(statement)

    def _detach(self, session: Session, parent: str, name: str) -> bool:
        """Remove the entry *name* under *parent*: a file with its pieces, a directory into
        the trash. Returns whether a directory went to the trash."""
        found = session.execute(
            select(SqlSpaceEntry.entry_id, SqlSpaceEntry.is_dir)
            .where(SqlSpaceEntry.parent_id == parent, SqlSpaceEntry.name == name)
            .with_for_update()
        ).first()
        if found is None:
            return False
        session.execute(
            delete(SqlSpaceEntry).where(
                SqlSpaceEntry.parent_id == parent, SqlSpaceEntry.name == name
            )
        )
        if found.is_dir:
            self._insert_ignore(session, SqlSpaceTrash, {"dir_id": found.entry_id})
            return True
        session.execute(delete(SqlSpaceChunk).where(SqlSpaceChunk.file_id == found.entry_id))
        return False

    def _drain_step(self, session: Session, budget: int) -> int:
        """Remove up to about *budget* rows under trashed directories; how many went."""
        trashed = (
            session.execute(
                select(SqlSpaceTrash.dir_id)
                .order_by(SqlSpaceTrash.dir_id)
                .limit(_TRASH_DIRS_PER_TRANSACTION)
                .with_for_update(skip_locked=True)
            )
            .scalars()
            .all()
        )
        removed = 0
        for dir_id in trashed:
            if removed >= budget:
                break
            children = session.execute(
                select(
                    SqlSpaceEntry.name,
                    SqlSpaceEntry.entry_id,
                    SqlSpaceEntry.is_dir,
                    SqlSpaceEntry.size,
                )
                .where(SqlSpaceEntry.parent_id == dir_id)
                .order_by(SqlSpaceEntry.name)
                .limit(budget - removed)
            ).all()
            if not children:
                session.execute(delete(SqlSpaceTrash).where(SqlSpaceTrash.dir_id == dir_id))
                removed += 1
                continue
            taken = []
            for child in children:
                cost = 1 if child.is_dir else 1 + max(1, math.ceil(child.size / CHUNK_BYTES))
                if taken and removed + cost > budget:
                    break
                taken.append(child)
                removed += cost
            files = [child.entry_id for child in taken if not child.is_dir]
            if files:
                session.execute(delete(SqlSpaceChunk).where(SqlSpaceChunk.file_id.in_(files)))
            session.execute(
                delete(SqlSpaceEntry).where(
                    SqlSpaceEntry.parent_id == dir_id,
                    SqlSpaceEntry.name.in_([child.name for child in taken]),
                )
            )
            for child in taken:
                if child.is_dir:
                    self._insert_ignore(session, SqlSpaceTrash, {"dir_id": child.entry_id})
        return removed

    def _drain_trash(self, budget: int | None = None) -> int:
        """Remove up to about *budget* (default :data:`TRASH_ROWS_PER_CALL`) rows of detached
        trees, a transaction at a time; how many went."""
        budget = TRASH_ROWS_PER_CALL if budget is None else budget
        removed = 0
        while removed < budget:
            step = min(_TRASH_ROWS_PER_TRANSACTION, budget - removed)
            done = run_write_transaction(
                self._writes,
                "drain_trash",
                lambda session, step=step: self._drain_step(session, step),
            )
            if done == 0:
                break
            removed += done
        return removed

    @contextlib.contextmanager
    def _exclusive(self, key: str) -> Iterator[bool]:
        """Hold the lock *key* across every process on this database for the whole block,
        waiting up to :data:`EXCLUSIVE_WAIT_S`; yields whether it is held. Nested holds of
        one lock in a thread share the outer hold."""
        if self._advisory_locks:
            held = _HELD_LOCKS.__dict__.setdefault("keys", {})
            mine: tuple[int, str] = (id(self), key)
        else:
            # SQLite: one of a fixed set of lock files beside the database.
            held = _HELD_LOCKS.__dict__.setdefault("files", {})
            stripe = int(key[:8], 16) % _LOCK_STRIPES
            mine = (0, str(self._lock_dir() / f"x{stripe:04d}.lock"))
        if held.get(mine):
            held[mine] += 1
            try:
                yield True
            finally:
                held[mine] -= 1
            return
        with contextlib.ExitStack() as stack:
            if self._advisory_locks:
                # The lock ends with this transaction, so it lasts exactly as long as the
                # block and never outlives a holder that stopped.
                session = stack.enter_context(self._sessions()[2]("exclusive"))
                if not self._wait_for_advisory_lock(session, key):
                    yield False
                    return
            else:
                lock = FileLock(mine[1], timeout=EXCLUSIVE_WAIT_S)
                try:
                    lock.acquire()
                except Timeout:
                    yield False
                    return
                stack.callback(lock.release)
            held[mine] = 1
            try:
                yield True
            finally:
                held.pop(mine, None)

    def _lock_dir(self) -> Path:
        """The directory of a SQLite database's lock files, created on first use."""
        database = make_url(self._database_uri).database
        if not database or database == ":memory:":
            raise RuntimeError("The database space store needs a SQLite database file")
        # The real path, so stores opening one database through a symlink share each lock.
        directory = Path(f"{Path(database).resolve()}.space-locks")
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    @staticmethod
    def _wait_for_advisory_lock(session: Session, key: str) -> bool:
        number = int.from_bytes(
            hashlib.sha256(f"omnigent.spaces\n{key}".encode()).digest()[:8], "big", signed=True
        )
        deadline = time.monotonic() + EXCLUSIVE_WAIT_S
        while True:
            if session.execute(
                text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": number}
            ).scalar():
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(_LOCK_POLL_S)

    # ── SpaceStore ────────────────────────────────────

    @staticmethod
    def _to_space(row: SqlSpace) -> Space:
        return Space(
            id=row.space_id,
            owner_id=row.owner_id,
            name=row.name,
            created_at=row.created_at_us / 1_000_000,
            owner_registration=row.owner_registration,
        )

    @staticmethod
    def _check_name(name: str) -> None:
        if not isinstance(name, str) or not 1 <= len(name) <= MAX_SPACE_NAME_CHARS:
            raise InvalidInput(f"A space name is 1 to {MAX_SPACE_NAME_CHARS} characters")

    def create(self, owner_id: str, name: str, *, owner_registration: str | None = None) -> Space:
        self._check_name(name)
        if len(owner_id) > _MAX_USER_ID_CHARS or (
            owner_registration is not None and len(owner_registration) > _MAX_REGISTRATION_CHARS
        ):
            raise InvalidInput("The owner's ID is too long for the space store")
        created_at_us = _now_us()
        space = Space(
            id=uuid.uuid4().hex,
            owner_id=owner_id,
            name=name,
            created_at=created_at_us / 1_000_000,
            owner_registration=owner_registration,
        )

        def write(session: Session) -> None:
            session.execute(
                insert(SqlSpace).values(
                    space_id=space.id,
                    owner_key=_user_key(owner_id, owner_registration),
                    owner_id=owner_id,
                    owner_registration=owner_registration,
                    name=name,
                    created_at_us=created_at_us,
                )
            )
            session.execute(
                insert(SqlSpaceEntry).values(
                    parent_id=_SPACES_ROOT,
                    name=space.id,
                    entry_id=uuid.uuid4().hex,
                    is_dir=True,
                    size=0,
                )
            )

        run_write_transaction(self._writes, "create_space", write)
        return space

    def get(self, space_id: str) -> Space | None:
        if not isinstance(space_id, str) or SPACE_ID_PATTERN.fullmatch(space_id) is None:
            return None
        with self._reads("get_space") as session:
            row = session.get(SqlSpace, space_id)
            return None if row is None else self._to_space(row)

    def get_many(self, space_ids: Iterable[str]) -> dict[str, Space]:
        wanted = [
            space_id
            for space_id in dict.fromkeys(space_ids)
            if isinstance(space_id, str) and SPACE_ID_PATTERN.fullmatch(space_id)
        ]
        found: dict[str, Space] = {}
        for batch in batched(wanted, _GET_MANY_BATCH):
            with self._reads("get_spaces") as session:
                rows = session.execute(select(SqlSpace).where(SqlSpace.space_id.in_(batch)))
                found.update((row.space_id, self._to_space(row)) for row in rows.scalars())
        return found

    def list_owned_page(
        self,
        owner_id: str,
        *,
        limit: int,
        after: str | None = None,
        owner_registration: str | None = None,
    ) -> tuple[list[Space], str | None]:
        if type(limit) is not int or not 1 <= limit <= MAX_OWNED_PAGE_SIZE:
            raise InvalidInput(f"limit must be an integer in 1..{MAX_OWNED_PAGE_SIZE}")
        statement = select(SqlSpace).where(
            SqlSpace.owner_key == _user_key(owner_id, owner_registration)
        )
        if after is not None:
            match = _OWNER_CURSOR.fullmatch(after) if isinstance(after, str) else None
            if match is None:
                raise InvalidInput("Invalid cursor")
            statement = statement.where(
                tuple_(SqlSpace.created_at_us, SqlSpace.space_id)
                > tuple_(literal(int(match.group(1))), literal(match.group(2)))
            )
        statement = statement.order_by(SqlSpace.created_at_us, SqlSpace.space_id).limit(limit + 1)
        with self._reads("list_owned_spaces") as session:
            rows = session.execute(statement).scalars().all()
        page = rows[:limit]
        owned = [
            self._to_space(row)
            for row in page
            if row.owner_id == owner_id and row.owner_registration == owner_registration
        ]
        cursor = f"{page[-1].created_at_us}.{page[-1].space_id}" if len(rows) > limit else None
        return owned, cursor

    def rename(self, space_id: str, name: str) -> Space | None:
        self._check_name(name)
        if not isinstance(space_id, str) or SPACE_ID_PATTERN.fullmatch(space_id) is None:
            return None

        def write(session: Session) -> Space | None:
            row = session.execute(
                select(SqlSpace).where(SqlSpace.space_id == space_id).with_for_update()
            ).scalar_one_or_none()
            if row is None:
                return None
            session.execute(
                update(SqlSpace).where(SqlSpace.space_id == space_id).values(name=name)
            )
            renamed = self._to_space(row)
            return Space(
                renamed.id,
                renamed.owner_id,
                name,
                renamed.created_at,
                renamed.owner_registration,
            )

        return run_write_transaction(self._writes, "rename_space", write)

    def delete(self, space_id: str) -> bool:
        if not isinstance(space_id, str) or SPACE_ID_PATTERN.fullmatch(space_id) is None:
            return False

        def write(session: Session) -> bool:
            found = session.execute(
                select(SqlSpace.space_id).where(SqlSpace.space_id == space_id).with_for_update()
            ).first()
            if found is None:
                return False
            session.execute(delete(SqlSpace).where(SqlSpace.space_id == space_id))
            self._detach(session, _SPACES_ROOT, space_id)
            return True

        deleted = run_write_transaction(self._writes, "delete_space", write)
        if deleted:
            self._drain_trash()
        return deleted

    def space_files(self, space_id: str) -> SpaceFiles:
        if not isinstance(space_id, str) or SPACE_ID_PATTERN.fullmatch(space_id) is None:
            raise NotFound("Space not found")
        return SqlSpaceFiles(self, _SPACES_ROOT, space_id, create_root=False)

    def user_files(self, user_id: str, *, owner_registration: str | None = None) -> SpaceFiles:
        return SqlSpaceFiles(
            self, _USERS_ROOT, _user_key(user_id, owner_registration), create_root=True
        )

    def delete_user_files(self, user_id: str, *, owner_registration: str | None = None) -> None:
        key = _user_key(user_id, owner_registration)
        if run_write_transaction(
            self._writes,
            "delete_user_files",
            lambda session: self._detach(session, _USERS_ROOT, key),
        ):
            self._drain_trash()

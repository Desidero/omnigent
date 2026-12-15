"""Copying spaces from the earlier database store's tables into the volume store."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa

import omnigent.stores.space_store.databricks_volume as volume_module
import omnigent.stores.space_store.sql_to_volume as copy_module
from omnigent.db.db_models import Uuid16
from omnigent.spaces.accounts import _CLEANUP_REGISTRATION, _CLEANUP_SCOPE
from omnigent.stores.space_store import Conflict, NotFound, Space, _user_key
from omnigent.stores.space_store.sql_to_volume import (
    LEDGER_DIR,
    CopyReport,
    SourceError,
    SourceMissing,
    _Source,
    app_settings,
    copy_spaces_to_volume,
    create_source_engine,
)
from tests.stores.fake_databricks_files import (
    VOLUME_ROOT,
    FakeWorkspaceClient,
    make_volume_space_store,
)

ALICE = "alice@example.com"
BOB = "bob@example.com"
SPACES_ROOT = f"{1:032x}"
USERS_ROOT = f"{2:032x}"
CHUNK_BYTES = 16_000

# The tables as the old store's first migration made them on SQLite.
_METADATA = sa.MetaData()
SPACES = sa.Table(
    "spaces_spaces",
    _METADATA,
    sa.Column("space_id", sa.String(64), primary_key=True),
    sa.Column("owner_key", sa.String(32), nullable=False),
    sa.Column("owner_id", sa.String(1024), nullable=False),
    sa.Column("owner_registration", sa.String(255), nullable=True),
    sa.Column("name", sa.String(120), nullable=False),
    sa.Column("created_at_us", sa.BigInteger(), nullable=False),
    sa.Index("ix_spaces_spaces_owner", "owner_key", "created_at_us", "space_id"),
)
ENTRIES = sa.Table(
    "spaces_entries",
    _METADATA,
    sa.Column("parent_id", Uuid16(), primary_key=True),
    sa.Column("name", sa.String(255), primary_key=True),
    sa.Column("entry_id", Uuid16(), nullable=False),
    sa.Column("is_dir", sa.Boolean(), nullable=False),
    sa.Column("size", sa.Integer(), nullable=False),
)
CHUNKS = sa.Table(
    "spaces_chunks",
    _METADATA,
    sa.Column("file_id", Uuid16(), primary_key=True),
    sa.Column("seq", sa.Integer(), primary_key=True, autoincrement=False),
    sa.Column("data", sa.LargeBinary(), nullable=False),
)
TRASH = sa.Table("spaces_trash", _METADATA, sa.Column("dir_id", Uuid16(), primary_key=True))


class OldStore:
    """Writes rows the way the old database store did."""

    def __init__(self, engine: sa.Engine) -> None:
        self.engine = engine
        _METADATA.create_all(engine)

    def space(self, owner: str, name: str, created_at_us: int, registration: str | None = None):
        space_id = uuid.uuid4().hex
        root = uuid.uuid4().hex
        with self.engine.begin() as connection:
            connection.execute(
                SPACES.insert().values(
                    space_id=space_id,
                    owner_key=_user_key(owner, registration),
                    owner_id=owner,
                    owner_registration=registration,
                    name=name,
                    created_at_us=created_at_us,
                )
            )
            connection.execute(
                ENTRIES.insert().values(
                    parent_id=SPACES_ROOT, name=space_id, entry_id=root, is_dir=True, size=0
                )
            )
        expected = Space(space_id, owner, name, created_at_us / 1_000_000, registration)
        return expected, root

    def user_root(self, user_id: str) -> str:
        return self.mkdir(USERS_ROOT, _user_key(user_id))

    def mkdir(self, parent: str, name: str) -> str:
        directory = uuid.uuid4().hex
        with self.engine.begin() as connection:
            connection.execute(
                ENTRIES.insert().values(
                    parent_id=parent, name=name, entry_id=directory, is_dir=True, size=0
                )
            )
        return directory

    def file(self, parent: str, name: str, value: dict, *, incomplete: bool = False) -> None:
        """A file's row and pieces; *incomplete* records one byte more than the pieces hold."""
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
        file_id = uuid.uuid4().hex
        size = len(encoded) + (1 if incomplete else 0)
        with self.engine.begin() as connection:
            connection.execute(
                ENTRIES.insert().values(
                    parent_id=parent, name=name, entry_id=file_id, is_dir=False, size=size
                )
            )
            for seq, start in enumerate(range(0, len(encoded), CHUNK_BYTES)):
                connection.execute(
                    CHUNKS.insert().values(
                        file_id=file_id, seq=seq, data=encoded[start : start + CHUNK_BYTES]
                    )
                )

    def detach(self, parent: str, name: str) -> None:
        """Delete an entry as the old store did: a file with its pieces, a directory
        into the trash with its contents left for a later cleanup."""
        with self.engine.begin() as connection:
            row = connection.execute(
                sa.select(ENTRIES).where(ENTRIES.c.parent_id == parent, ENTRIES.c.name == name)
            ).one()
            connection.execute(
                ENTRIES.delete().where(ENTRIES.c.parent_id == parent, ENTRIES.c.name == name)
            )
            if row.is_dir:
                connection.execute(TRASH.insert().values(dir_id=row.entry_id))
            else:
                connection.execute(CHUNKS.delete().where(CHUNKS.c.file_id == row.entry_id))

    def delete_space(self, space_id: str) -> None:
        with self.engine.begin() as connection:
            connection.execute(SPACES.delete().where(SPACES.c.space_id == space_id))
        self.detach(SPACES_ROOT, space_id)

    def dump(self) -> dict[str, list[Any]]:
        with self.engine.connect() as connection:
            return {
                table.name: sorted(tuple(row) for row in connection.execute(sa.select(table)))
                for table in (SPACES, ENTRIES, CHUNKS, TRASH)
            }


@pytest.fixture
def old(tmp_path: Path) -> Iterator[OldStore]:
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    yield OldStore(engine)
    engine.dispose()


def _tree(files: Any) -> dict[str, tuple[bool, bytes]]:
    return {path: (entry.is_directory, entry.content) for path, entry in files.tree().items()}


def _populate(old: OldStore) -> dict[str, Any]:
    """Two of Alice's spaces, one of Bob's (with a registration), and Alice's own files."""
    board, board_root = old.space(ALICE, "Board", 1_700_000_000_123_456)
    code = old.mkdir(board_root, "code")
    old.file(code, "index.json", {"html": "<p>hi</p>"})
    cards = old.mkdir(old.mkdir(board_root, "data"), "cards")
    card = old.mkdir(cards, "c1")
    big = {"text": "é" * 20_000}  # Over two pieces.
    old.file(card, "00000001.json", big)
    old.mkdir(old.mkdir(board_root, "empty"), "nested")
    notes, notes_root = old.space(ALICE, "Notes", 1_700_000_100_000_000)
    old.file(notes_root, "top.json", {"n": 1})
    bobs, _ = old.space(BOB, "Bob's", 1_700_000_200_000_000, registration="reg-1")
    alice_root = old.user_root(ALICE)
    old.file(alice_root, "spaces.json", {"space_folders": True})
    draft_dir = old.mkdir(old.mkdir(alice_root, "spaces"), bobs.id)
    old.file(draft_dir, "draft.json", {"draft": "x"})
    return {"board": board, "notes": notes, "bobs": bobs, "big": big}


def test_copies_spaces_files_and_user_scopes(old: OldStore) -> None:
    made = _populate(old)
    store, _, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store)

    assert report.errors == []
    assert (report.spaces_copied, report.spaces_skipped) == (3, 0)
    assert (report.user_scopes_copied, report.files_copied, report.files_skipped) == (1, 5, 0)
    board, notes, bobs = made["board"], made["notes"], made["bobs"]
    assert store.get(board.id) == board
    assert store.get(bobs.id) == bobs
    owned, cursor = store.list_owned_page(ALICE, limit=10)
    assert sorted(space.id for space in owned) == sorted([board.id, notes.id])
    assert cursor is None
    assert store.list_owned_page(BOB, limit=10, owner_registration="reg-1")[0] == [bobs]
    files = store.space_files(board.id)
    assert files.list_paths("data") == ["cards"]
    assert files.list_paths("empty") == ["nested"]
    assert files.read_json("data/cards/c1/00000001.json") == made["big"]
    assert store.template_files(store.template_id(board.id)).read_json("index.json") == {
        "html": "<p>hi</p>"
    }
    assert store.space_files(notes.id).read_json("top.json") == {"n": 1}
    alice = store.user_files(ALICE)
    assert alice.read_json("spaces.json") == {"space_folders": True}
    assert alice.read_json(f"spaces/{bobs.id}/draft.json") == {"draft": "x"}


def test_a_second_run_copies_nothing_and_changes_nothing(old: OldStore) -> None:
    _populate(old)
    store, fake, _ = make_volume_space_store()
    copy_spaces_to_volume(old.engine, store)
    before = _tree(fake)

    again = copy_spaces_to_volume(old.engine, store)

    assert again.errors == []
    assert (again.spaces_copied, again.spaces_skipped) == (0, 3)
    assert (again.user_scopes_copied, again.user_scopes_skipped) == (0, 1)
    assert (again.files_copied, again.directories) == (0, 0)
    assert _tree(fake) == before


def test_an_interrupted_run_resumes_without_overwriting(old: OldStore) -> None:
    made = _populate(old)
    store, fake, _ = make_volume_space_store()
    board = made["board"]
    # A run that stopped after the space and one file went in, before its record.
    assert store.import_space(board) is True
    store.space_files(board.id).mkdirs("code")
    store.space_files(board.id).create_json("code/index.json", {"html": "newer"})

    report = copy_spaces_to_volume(old.engine, store)

    assert report.errors == []
    assert (report.spaces_copied, report.spaces_skipped) == (2, 1)
    assert (report.files_copied, report.files_skipped) == (4, 1)
    assert store.space_files(board.id).read_json("code/index.json") == {"html": "newer"}
    assert f"{LEDGER_DIR}/done/spaces/{board.id}" in "\n".join(fake.tree())


def test_spaces_deleted_after_the_copy_stay_deleted(old: OldStore) -> None:
    made = _populate(old)
    store, _, _ = make_volume_space_store()
    copy_spaces_to_volume(old.engine, store)
    assert store.delete(made["notes"].id)

    report = copy_spaces_to_volume(old.engine, store)

    assert report.spaces_copied == 0
    assert store.get(made["notes"].id) is None


def test_deleted_spaces_directories_and_files_are_not_copied(old: OldStore) -> None:
    kept, kept_root = old.space(ALICE, "Kept", 1_700_000_000_000_000)
    gone_dir = old.mkdir(kept_root, "old")
    old.file(gone_dir, "a.json", {"a": 1})
    old.file(kept_root, "b.json", {"b": 1})
    old.file(kept_root, "c.json", {"c": 1})
    old.detach(kept_root, "old")
    old.detach(kept_root, "c.json")
    dropped, dropped_root = old.space(ALICE, "Dropped", 1_700_000_100_000_000)
    old.file(dropped_root, "d.json", {"d": 1})
    old.delete_space(dropped.id)
    store, fake, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store)

    assert (report.spaces_copied, report.files_copied, report.errors) == (1, 1, [])
    kept_files = store.space_files(kept.id)
    assert kept_files.read_json("b.json") == {"b": 1}
    with pytest.raises(NotFound):
        kept_files.read_json("c.json")
    with pytest.raises(NotFound):
        kept_files.list_paths("old")
    assert store.get(dropped.id) is None
    assert not any(dropped.id in path for path in fake.tree())


def test_the_source_tables_are_left_unchanged(old: OldStore) -> None:
    _populate(old)
    before = old.dump()
    store, _, _ = make_volume_space_store()

    copy_spaces_to_volume(old.engine, store)
    copy_spaces_to_volume(old.engine, store, dry_run=True)

    assert old.dump() == before


def test_a_dry_run_counts_and_writes_nothing(old: OldStore) -> None:
    _populate(old)
    store, fake, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store, dry_run=True)

    assert report.dry_run
    assert (report.spaces_copied, report.user_scopes_copied, report.files_copied) == (3, 1, 5)
    assert report.errors == []
    assert _tree(fake) == {}


def test_a_database_without_the_tables_is_refused(tmp_path: Path) -> None:
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'empty.db'}")
    store, _, _ = make_volume_space_store()
    try:
        with pytest.raises(SourceMissing, match="spaces_spaces"):
            copy_spaces_to_volume(engine, store)
    finally:
        engine.dispose()


def test_import_space_skips_its_own_space_and_refuses_another_owners() -> None:
    store, _, _ = make_volume_space_store()
    created = store.create(ALICE, "Mine")

    assert store.import_space(created) is False
    with pytest.raises(Conflict) as refused:
        store.import_space(Space(created.id, BOB, "Other", 1.0))

    assert refused.value.reason == "owner_mismatch"
    assert store.get(created.id) == created
    assert store.list_owned_page(BOB, limit=10)[0] == []


def test_a_failed_import_is_resumed_with_its_own_marker(monkeypatch: pytest.MonkeyPatch) -> None:
    store, fake, _ = make_volume_space_store()
    monkeypatch.setattr(volume_module, "_OWNER_SEGMENT_SIZE", 1)
    space = Space(uuid.uuid4().hex, ALICE, "Board", 1_700_000_000.5)
    real_create_directory = fake.create_directory
    failures = [RuntimeError("the Files API failed")]

    def create_directory(path: str) -> None:
        if failures:
            raise failures.pop()
        real_create_directory(path)

    monkeypatch.setattr(fake, "create_directory", create_directory)
    with pytest.raises(RuntimeError):
        store.import_space(space)
    # Nothing it wrote was removed: its marker fills the one-marker segment.
    marker = f"{VOLUME_ROOT}/owners/{_user_key(ALICE)}/s00000000/{space.id}"
    assert marker in fake.tree()

    assert store.import_space(space) is True

    assert store.get(space.id) == space
    assert store.list_owned_page(ALICE, limit=10) == ([space], None)
    assert not any("/s00000001/" in path for path in fake.tree())


def test_app_settings_follow_the_app_environment() -> None:
    settings = app_settings(
        {
            "PGHOST": "db.example.com",
            "PGUSER": "app-sp",
            "PGDATABASE": "omnigent",
            "AP_LAKEBASE_ENDPOINT": "projects/p/branches/b/endpoints/e",
            "AP_ARTIFACT_VOLUME_PATH": "/Volumes/c/s/v",
        }
    )

    assert settings.database_url == (
        "postgresql+psycopg://app-sp@db.example.com:5432/omnigent?sslmode=require"
    )
    assert settings.lakebase_endpoint == "projects/p/branches/b/endpoints/e"
    assert settings.volume_root == "dbfs:/Volumes/c/s/v/spaces"


def test_the_command_needs_a_postgres_database_and_a_volume_root() -> None:
    from click.testing import CliRunner

    from omnigent.cli import cli

    runner = CliRunner()
    missing = runner.invoke(cli, ["debug", "copy-spaces-to-volume", "--dry-run"])
    sqlite = runner.invoke(
        cli,
        [
            "debug",
            "copy-spaces-to-volume",
            "--database-url",
            "sqlite:///spaces.db",
            "--volume-root",
            "dbfs:/Volumes/c/s/v/spaces",
        ],
    )

    assert missing.exit_code == 2
    assert "--database-url and --volume-root, or --app-env" in missing.output
    assert sqlite.exit_code == 2
    assert "must be a PostgreSQL database" in sqlite.output


def test_a_space_id_another_owner_holds_is_not_copied_into(old: OldStore) -> None:
    space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
    old.file(root, "top.json", {"n": 1})
    store, _, _ = make_volume_space_store()
    store.import_space(Space(space.id, BOB, "Bob's", 1.0))

    report = copy_spaces_to_volume(old.engine, store)

    assert report.spaces_copied == 0
    assert report.files_copied == 0
    assert any("owner_mismatch" in error or "another owner" in error for error in report.errors)
    with pytest.raises(NotFound):
        store.space_files(space.id).read_json("top.json")
    assert store.get(space.id).owner_id == BOB


def test_a_directory_in_the_place_of_a_file_is_an_error(old: OldStore) -> None:
    space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
    old.file(root, "top.json", {"n": 1})
    store, fake, _ = make_volume_space_store()
    store.import_space(space)
    store.space_files(space.id).mkdirs("top.json")

    report = copy_spaces_to_volume(old.engine, store)

    assert report.files_skipped == 0
    assert [error for error in report.errors if "top.json" in error]
    assert not any(f"done/spaces/{space.id}" in path for path in fake.tree())


def test_reserved_volume_names_are_reported_and_left_for_a_retry(old: OldStore) -> None:
    space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
    old.file(root, "old.g12", {"n": 1})
    old.file(root, "ok.json", {"n": 2})
    store, fake, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store)

    assert report.files_copied == 1
    assert [error for error in report.errors if "old.g12" in error]
    assert not any(f"done/spaces/{space.id}" in path for path in fake.tree())


def test_a_user_scope_with_only_root_files_is_copied(old: OldStore) -> None:
    old.file(old.user_root(ALICE), "spaces.json", {"space_folders": True})
    store, _, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store)

    assert (report.errors, report.user_scopes_copied, report.files_copied) == ([], 1, 1)
    assert store.user_files(ALICE).read_json("spaces.json") == {"space_folders": True}


def test_the_deleted_account_cleanup_keeps_its_queue_but_not_its_cursors(old: OldStore) -> None:
    root = old.mkdir(USERS_ROOT, _user_key(_CLEANUP_SCOPE, _CLEANUP_REGISTRATION))
    old.file(old.mkdir(root, "keys"), "k1.json", {"segment": 0})
    old.file(old.mkdir(old.mkdir(root, "cursors"), "k1"), "1.json", {"after": "123.abc"})
    store, _, _ = make_volume_space_store()

    report = copy_spaces_to_volume(old.engine, store)

    assert report.errors == []
    files = store.user_files(_CLEANUP_SCOPE, owner_registration=_CLEANUP_REGISTRATION)
    assert files.read_json("keys/k1.json") == {"segment": 0}
    with pytest.raises(NotFound):
        files.list_paths("cursors")


def test_a_space_deleted_after_an_interrupted_run_stays_deleted(old: OldStore) -> None:
    space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
    old.file(root, "a.json", {"a": 1})
    old.file(root, "b.json", {"b": 1}, incomplete=True)
    store, _, _ = make_volume_space_store()
    first = copy_spaces_to_volume(old.engine, store)
    assert first.spaces_copied == 1
    assert first.errors
    assert store.delete(space.id)

    again = copy_spaces_to_volume(old.engine, store)

    assert (again.spaces_copied, again.spaces_skipped, again.errors) == (0, 1, [])
    assert store.get(space.id) is None


def test_a_user_scope_deleted_after_an_interrupted_run_stays_deleted(old: OldStore) -> None:
    root = old.user_root(ALICE)
    old.file(root, "spaces.json", {"space_folders": True})
    old.file(root, "z.json", {"z": 1}, incomplete=True)
    store, _, _ = make_volume_space_store()
    first = copy_spaces_to_volume(old.engine, store)
    assert (first.user_scopes_copied, len(first.errors)) == (0, 1)
    store.delete_user_files(ALICE)

    again = copy_spaces_to_volume(old.engine, store)

    assert (again.user_scopes_copied, again.user_scopes_skipped, again.errors) == (0, 1, [])
    with pytest.raises(NotFound):
        store.user_files(ALICE).read_json("spaces.json")


def test_a_user_scope_deleted_and_used_again_after_an_interrupted_run_stays_deleted(
    old: OldStore,
) -> None:
    root = old.user_root(ALICE)
    old.file(root, "spaces.json", {"space_folders": True})
    old.file(root, "z.json", {"z": 1}, incomplete=True)
    store, _, _ = make_volume_space_store()
    copy_spaces_to_volume(old.engine, store)
    store.delete_user_files(ALICE)
    store.user_files(ALICE).mkdirs("shelf")

    again = copy_spaces_to_volume(old.engine, store)

    assert (again.user_scopes_copied, again.user_scopes_skipped, again.errors) == (0, 1, [])
    with pytest.raises(NotFound):
        store.user_files(ALICE).read_json("spaces.json")


def test_a_user_scope_deleted_in_the_volume_before_its_copy_is_not_copied(
    old: OldStore,
) -> None:
    old.file(old.user_root(ALICE), "spaces.json", {"space_folders": True})
    store, _, _ = make_volume_space_store()
    store.user_files(ALICE).mkdirs("shelf")
    store.delete_user_files(ALICE)

    report = copy_spaces_to_volume(old.engine, store)

    assert (report.user_scopes_copied, report.user_scopes_skipped, report.errors) == (0, 1, [])
    with pytest.raises(NotFound):
        store.user_files(ALICE).read_json("spaces.json")


def test_a_marker_that_cannot_be_written_leaves_the_scope_for_a_retry(old: OldStore) -> None:
    space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
    old.file(root, "top.json", {"n": 1})
    store, fake, _ = make_volume_space_store()
    fake.create_directory(f"{VOLUME_ROOT}/{LEDGER_DIR}/started/spaces/{space.id}")

    report = copy_spaces_to_volume(old.engine, store)

    assert [error for error in report.errors if "copy marker" in error]
    assert report.files_copied == 0
    assert not any(f"done/spaces/{space.id}" in path for path in fake.tree())


def test_a_volume_failure_is_recorded_and_the_run_goes_on(
    old: OldStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = _populate(old)
    store, fake, _ = make_volume_space_store()
    real_upload = fake.upload

    def upload(path: str, contents: object, *, overwrite: bool = False) -> None:
        if path.endswith("/top.json"):
            raise RuntimeError("the Files API answered 503")
        real_upload(path, contents, overwrite=overwrite)

    monkeypatch.setattr(fake, "upload", upload)

    report = copy_spaces_to_volume(old.engine, store)

    assert [error for error in report.errors if "RuntimeError" in error and "top.json" in error]
    assert report.spaces_copied == 3
    assert store.space_files(made["board"].id).read_json("code/index.json") == {
        "html": "<p>hi</p>"
    }


def test_a_database_failure_stops_the_run(old: OldStore, monkeypatch: pytest.MonkeyPatch) -> None:
    _populate(old)
    store, _, _ = make_volume_space_store()

    def fail(*_args: object) -> dict:
        raise SourceError("OperationalError: connection lost")

    monkeypatch.setattr(_Source, "read_file", fail)
    with pytest.raises(SourceError):
        copy_spaces_to_volume(old.engine, store)


def test_the_source_connection_is_read_only(old: OldStore) -> None:
    _populate(old)
    source = _Source(old.engine)

    with pytest.raises(sa.exc.OperationalError, match="readonly"):
        with source._connection() as connection:
            connection.execute(SPACES.delete())

    assert len(old.dump()["spaces_spaces"]) == 3


def test_the_source_on_postgresql_reads_its_schema_read_only(_worker_db_uri: str) -> None:
    if not _worker_db_uri or sa.engine.make_url(_worker_db_uri).get_backend_name() != (
        "postgresql"
    ):
        pytest.skip("needs the PostgreSQL lane")
    engine = sa.create_engine(_worker_db_uri)
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE SCHEMA omx_spaces")
    try:
        old = OldStore(engine.execution_options(schema_translate_map={None: "omx_spaces"}))
        space, root = old.space(ALICE, "Board", 1_700_000_000_000_000)
        old.file(root, "top.json", {"n": 1})
        store, _, lock_engine = make_volume_space_store(db_uri=_worker_db_uri)

        report = copy_spaces_to_volume(engine, store)

        assert (report.spaces_copied, report.files_copied, report.errors) == (1, 1, [])
        assert store.space_files(space.id).read_json("top.json") == {"n": 1}
        with pytest.raises(sa.exc.InternalError, match="read-only"):
            with _Source(engine)._connection() as connection:
                connection.exec_driver_sql("DELETE FROM omx_spaces.spaces_spaces")
        store.close()
        lock_engine.dispose()
    finally:
        with engine.begin() as connection:
            connection.exec_driver_sql("DROP SCHEMA omx_spaces CASCADE")
        engine.dispose()


def test_lakebase_tokens_are_minted_once_and_renewed(monkeypatch: pytest.MonkeyPatch) -> None:
    minted: list[str] = []

    class Postgres:
        def generate_database_credential(self, *, endpoint: str) -> Any:
            minted.append(endpoint)
            return type("Credential", (), {"token": f"token-{len(minted)}"})()

    client = type("Client", (), {"postgres": Postgres()})()
    engine = create_source_engine(
        "sqlite://", lakebase_endpoint="projects/p/branches/b/endpoints/e", workspace_client=client
    )
    clock = [1000.0]
    monkeypatch.setattr(copy_module.time, "monotonic", lambda: clock[0])

    def connect() -> dict:
        params: dict = {}
        for listener in engine.dialect.dispatch.do_connect:
            listener(engine.dialect, None, [], params)
        return params

    assert connect()["password"] == "token-1"
    assert connect()["password"] == "token-1"
    clock[0] += 51 * 60
    assert connect()["password"] == "token-2"
    assert minted == ["projects/p/branches/b/endpoints/e"] * 2
    engine.dispose()


def _run_command(monkeypatch: pytest.MonkeyPatch, args: list[str], env: dict[str, str]) -> Any:
    """Run the command with the database, store and copy replaced; returns
    ``(result, calls)`` where *calls* records what they were given."""
    import databricks.sdk
    from click.testing import CliRunner

    from omnigent.cli import cli

    calls: dict[str, Any] = {}

    class Store:
        def __init__(self, volume_root: str, **options: Any) -> None:
            calls["volume_root"] = volume_root

        def close(self) -> None:
            calls["closed"] = True

    def engine(url: str, *, lakebase_endpoint: str | None, workspace_client: Any) -> Any:
        calls.update(url=url, endpoint=lakebase_endpoint)
        return type("Engine", (), {"dispose": lambda self: None})()

    monkeypatch.setattr(databricks.sdk, "WorkspaceClient", lambda: FakeWorkspaceClient())
    monkeypatch.setattr(volume_module, "DatabricksVolumeSpaceStore", Store)
    monkeypatch.setattr(copy_module, "create_source_engine", engine)
    monkeypatch.setattr(
        copy_module, "copy_spaces_to_volume", lambda *_a, **_k: CopyReport(spaces_copied=2)
    )
    result = CliRunner().invoke(cli, ["debug", "copy-spaces-to-volume", *args], env=env)
    return result, calls


def test_the_command_shows_only_the_database_host_and_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    url = "postgresql+psycopg://me:secret1@db.example.com:5432/omni?password=secret2"
    result, calls = _run_command(
        monkeypatch, ["--database-url", url, "--volume-root", "dbfs:/Volumes/c/s/v/spaces"], {}
    )

    assert result.exit_code == 0, result.output
    assert "db.example.com/omni" in result.output
    assert "secret" not in result.output
    assert "spaces copied: 2" in result.output
    assert calls["closed"]


def test_the_command_takes_the_app_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    env = {
        "PGHOST": "db.example.com",
        "PGUSER": "app-sp",
        "PGDATABASE": "omni",
        "AP_LAKEBASE_ENDPOINT": "projects/p/branches/b/endpoints/e",
        "AP_ARTIFACT_VOLUME_PATH": "/Volumes/c/s/v",
    }
    result, calls = _run_command(monkeypatch, ["--app-env", "--dry-run"], env)

    assert result.exit_code == 0, result.output
    assert calls["url"] == "postgresql+psycopg://app-sp@db.example.com:5432/omni?sslmode=require"
    assert calls["endpoint"] == "projects/p/branches/b/endpoints/e"
    assert calls["volume_root"] == "dbfs:/Volumes/c/s/v/spaces"
    assert "DRY RUN" in result.output

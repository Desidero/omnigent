"""SqlSpaceStore: the space store contract on both stores, and what the database store adds.

The contract tests run on the file store and on the database store, on SQLite and, with
``OMNIGENT_TEST_DB_URI`` set, on that database too.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import delete, func, inspect, select

import omnigent.stores.space_store.local as local_module
import omnigent.stores.space_store.sql as sql_module
from omnigent.db.utils import (
    _get_current_db_revision,
    _get_head_db_revision,
    get_or_create_engine,
)
from omnigent.stores.space_store import (
    MAX_FILE_BYTES,
    CapacityExceeded,
    Conflict,
    CorruptData,
    InvalidInput,
    NotFound,
    SpaceStore,
)
from omnigent.stores.space_store.local import LocalSpaceStore
from omnigent.stores.space_store.sql import (
    CHUNK_BYTES,
    SPACES_SIDE_STORE,
    SqlSpace,
    SqlSpaceChunk,
    SqlSpaceEntry,
    SqlSpaceStore,
    SqlSpaceTrash,
)

ALICE = "alice@example.com"
BOB = "bob@example.com"
_TABLES = {
    "spaces_spaces",
    "spaces_entries",
    "spaces_chunks",
    "spaces_trash",
    "spaces_alembic_version",
}


def clear_sql_spaces(store: SqlSpaceStore) -> None:
    """Empty the store's tables, which the shared test database keeps between tests."""
    with store._writes("test_cleanup") as session:
        for model in (SqlSpaceChunk, SqlSpaceEntry, SqlSpaceTrash, SqlSpace):
            session.execute(delete(model))


@pytest.fixture
def sql_store(db_uri: str) -> Iterator[SqlSpaceStore]:
    store = SqlSpaceStore(db_uri)
    yield store
    clear_sql_spaces(store)


@pytest.fixture(params=["files", "database"])
def store(request: pytest.FixtureRequest, tmp_path: Path) -> SpaceStore:
    if request.param == "files":
        return LocalSpaceStore(str(tmp_path / "spaces"))
    return request.getfixturevalue("sql_store")


def _rows(store: SqlSpaceStore, model: type) -> int:
    with store._reads("test_count") as session:
        return session.execute(select(func.count()).select_from(model)).scalar_one()


# ── The contract, on both stores ───────────────────────


def test_spaces_are_created_listed_renamed_and_deleted_per_owner(store: SpaceStore) -> None:
    first = store.create(ALICE, "Board")
    second = store.create(ALICE, "Report")
    other = store.create(BOB, "Tracker")
    assert len(first.id) == 32 and first.owner_id == ALICE
    assert store.get(first.id) == first

    assert sorted(space.id for space in store.iter_owned(ALICE)) == sorted([first.id, second.id])
    assert [space.id for space in store.iter_owned(BOB)] == [other.id]
    assert list(store.iter_owned("carol@example.com")) == []
    assert store.get_many([first.id, "f" * 32, other.id]) == {first.id: first, other.id: other}

    renamed = store.rename(first.id, "Launch board")
    assert renamed is not None and renamed.name == "Launch board"
    assert store.get(first.id) == renamed
    assert store.rename("f" * 32, "Nothing") is None

    store.space_files(first.id).mkdirs("data/cards")
    store.space_files(first.id).create_json("data/cards/one.json", {"title": "Ship"})
    assert store.delete(first.id) is True
    assert store.get(first.id) is None
    assert store.delete(first.id) is False
    assert [space.id for space in store.iter_owned(ALICE)] == [second.id]
    with pytest.raises(NotFound):
        store.space_files(first.id).read_json("data/cards/one.json")


@pytest.mark.parametrize("space_id", ["", "../x", "A" * 32, "-a", "a" * 65, 7])
def test_malformed_ids_name_no_space(store: SpaceStore, space_id: object) -> None:
    assert store.get(space_id) is None  # type: ignore[arg-type]


def test_files_are_create_only_and_read_back(store: SpaceStore) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    with pytest.raises(NotFound):
        files.create_json("data/x.json", {"n": 1})
    files.mkdirs("data")
    files.mkdirs("data")
    files.create_json("data/x.json", {"n": 1})
    with pytest.raises(Conflict) as conflict:
        files.create_json("data/x.json", {"n": 2})
    assert conflict.value.reason == "already_exists"
    assert files.read_json("data/x.json") == {"n": 1}
    files.mkdirs("data/sub")
    assert files.list_paths("data") == ["sub", "x.json"]
    # A directory and a file can't share a name, either way round.
    with pytest.raises(Conflict):
        files.create_json("data/sub", {"n": 3})
    with pytest.raises(InvalidInput):
        files.mkdirs("data/x.json/deeper")
    with pytest.raises(CorruptData):
        files.read_json("data/sub")
    with pytest.raises(NotFound):
        files.list_paths("missing")
    with pytest.raises(NotFound):
        files.list_paths("data/x.json")
    with pytest.raises(NotFound):
        files.read_json("data/missing.json")
    with pytest.raises(NotFound):
        files.read_json("data/x.json/inner.json")


def test_concurrent_creates_of_one_file_have_exactly_one_winner(store: SpaceStore) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    files.mkdirs("slots")
    outcomes: list[str] = []
    start = threading.Barrier(8)

    def write(index: int) -> None:
        start.wait()
        try:
            files.create_json("slots/00000001.json", {"writer": index})
            outcomes.append("won")
        except Conflict:
            outcomes.append("lost")

    threads = [threading.Thread(target=write, args=(index,)) for index in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes) == ["lost"] * 7 + ["won"]
    assert files.list_paths("slots") == ["00000001.json"]


@pytest.mark.parametrize(
    "path", ["/etc/passwd", "../escape.json", "data/../x.json", "data//x.json", "a\\b", "./x", ""]
)
def test_unsafe_paths_are_refused(store: SpaceStore, path: str) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    with pytest.raises(InvalidInput):
        files.read_json(path)
    with pytest.raises(InvalidInput):
        files.mkdirs(path)


def test_a_file_up_to_the_size_limit_round_trips_and_a_larger_one_is_refused(
    store: SpaceStore,
) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    files.mkdirs("code")
    # Multi-byte text, so pieces split inside characters.
    largest = {"html": "é" * ((MAX_FILE_BYTES - 16) // 2)}
    files.create_json("code/page.json", largest)
    assert files.read_json("code/page.json") == largest
    with pytest.raises(CapacityExceeded):
        files.create_json("code/big.json", {"text": "x" * MAX_FILE_BYTES})
    with pytest.raises(InvalidInput):
        files.create_json("code/inf.json", {"n": float("inf")})
    assert files.list_paths("code") == ["page.json"]


def test_each_user_and_registration_has_their_own_files(store: SpaceStore) -> None:
    for user in (ALICE, BOB, "../odd/user"):
        store.user_files(user).mkdirs("shelf")
        store.user_files(user).create_json("shelf/pins.json", {"owner": user})
    assert store.user_files(ALICE).read_json("shelf/pins.json") == {"owner": ALICE}
    assert store.user_files("../odd/user").read_json("shelf/pins.json") == {"owner": "../odd/user"}
    with pytest.raises(NotFound):
        store.user_files(ALICE, owner_registration="r2").read_json("shelf/pins.json")
    with pytest.raises(NotFound):
        store.user_files("carol@example.com").create_json("pins.json", {})


def test_writes_after_a_deletion_fail_and_never_bring_its_files_back(store: SpaceStore) -> None:
    space = store.create(ALICE, "Board")
    files = store.space_files(space.id)
    files.mkdirs("data/cards")
    assert store.delete(space.id) is True

    with pytest.raises(NotFound, match="Space not found"):
        files.mkdirs("data/cards/c1")
    with pytest.raises(NotFound, match="Space not found"):
        files.create_json("data/cards/x.json", {"a": 1})
    with pytest.raises(NotFound):
        files.list_paths("data")
    assert store.rename(space.id, "Renamed") is None


def test_delete_tree_removes_a_file_or_a_directory_at_once(store: SpaceStore) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    files.mkdirs("data/cards/c1")
    files.create_json("data/cards/c1/00000001.json", {"n": 1})
    files.create_json("data/top.json", {"n": 2})
    files.delete_tree("data/top.json")
    with pytest.raises(NotFound):
        files.read_json("data/top.json")
    files.delete_tree("data/cards")
    assert files.list_paths("data") == []
    with pytest.raises(NotFound):
        files.read_json("data/cards/c1/00000001.json")
    files.delete_tree("data/missing")
    files.delete_tree("nowhere/at/all")
    # The same path starts empty when made again.
    files.mkdirs("data/cards/c1")
    assert files.list_paths("data/cards/c1") == []
    files.create_json("data/cards/c1/00000001.json", {"n": 3})
    assert files.read_json("data/cards/c1/00000001.json") == {"n": 3}


def test_listings_page_in_code_point_order(store: SpaceStore) -> None:
    files = store.space_files(store.create(ALICE, "Board").id)
    files.mkdirs("d")
    names = ["b", "B", "a", "é", "Z", "_", "00000010.json", "00000002.json", "aa"]
    for name in names:
        files.create_json(f"d/{name}", {})
    assert files.list_paths("d") == sorted(names)
    pages, after, more = [], None, True
    while more:
        page, more = files.list_page("d", after=after, limit=4)
        pages.append(page)
        after = page[-1] if page else after
    assert pages == [sorted(names)[:4], sorted(names)[4:8], sorted(names)[8:]]
    assert files.list_page("d", after=max(names), limit=4) == ([], False)
    with pytest.raises(NotFound):
        files.list_page("missing", after=None, limit=4)


def test_owned_spaces_page_through_once_and_deletions_do_not_move_the_cursor(
    store: SpaceStore,
) -> None:
    made = {store.create(ALICE, f"Board {n}").id for n in range(7)}
    store.create(ALICE, "Other account", owner_registration="r2")
    seen: list[str] = []
    page, cursor = store.list_owned_page(ALICE, limit=3)
    seen += [space.id for space in page]
    # Deleting spaces already returned leaves the rest to come.
    for space_id in seen[:2]:
        store.delete(space_id)
    while cursor is not None:
        page, cursor = store.list_owned_page(ALICE, limit=3, after=cursor)
        seen += [space.id for space in page]
    assert sorted(seen) == sorted(made)
    assert store.owns_any(ALICE) and store.owns_any(ALICE, owner_registration="r2")
    assert not store.owns_any(BOB)
    for bad in ("nope", 7):
        with pytest.raises(InvalidInput):
            store.list_owned_page(ALICE, limit=3, after=bad)  # type: ignore[arg-type]
    with pytest.raises(InvalidInput):
        store.list_owned_page(ALICE, limit=0)


def test_deleting_a_users_files_empties_their_scope(store: SpaceStore) -> None:
    files = store.user_files(ALICE)
    files.mkdirs("spaces/one")
    files.create_json("spaces/one/draft.json", {"n": 1})
    store.user_files(BOB).mkdirs("shelf")
    store.delete_user_files(ALICE)
    with pytest.raises(NotFound):
        files.read_json("spaces/one/draft.json")
    with pytest.raises(NotFound):
        files.list_paths("spaces")
    store.delete_user_files(ALICE)
    files.mkdirs("spaces")
    assert files.list_paths("spaces") == []
    assert store.user_files(BOB).list_paths("shelf") == []


def test_exclusive_holds_against_other_threads_and_nests_in_one(
    store: SpaceStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_module, "_EXCLUSIVE_WAIT_S", 0.3)
    monkeypatch.setattr(sql_module, "EXCLUSIVE_WAIT_S", 0.3)
    space = store.create(ALICE, "Board")
    files = store.space_files(space.id)
    results: list[bool] = []

    def other_thread(name: str) -> None:
        with store.space_files(space.id).exclusive(name) as held:
            results.append(held)

    with files.exclusive("record") as held:
        assert held
        with files.exclusive("record") as nested:
            assert nested
        waiter = threading.Thread(target=other_thread, args=("record",))
        waiter.start()
        waiter.join()
        other = threading.Thread(target=other_thread, args=("another",))
        other.start()
        other.join()
    assert results == [False, True]
    after = threading.Thread(target=other_thread, args=("record",))
    after.start()
    after.join()
    assert results == [False, True, True]


# ── The database store ─────────────────────────────────


def test_tables_live_in_their_own_schema_and_leave_the_main_chain_alone(db_uri: str) -> None:
    engine = get_or_create_engine(db_uri)
    with engine.connect() as connection:
        main_versions = connection.exec_driver_sql("SELECT version_num FROM alembic_version").all()

    store = SqlSpaceStore(db_uri)
    try:
        store.create(ALICE, "Board")
        schema = SPACES_SIDE_STORE.schema_on(engine.dialect.name)
        inspector = inspect(engine)
        if schema is None:
            assert set(inspector.get_table_names()) >= _TABLES
        else:
            assert schema == "omx_spaces"
            assert set(inspector.get_table_names(schema=schema)) == _TABLES
            assert not _TABLES & set(inspector.get_table_names())
        with engine.connect() as connection:
            assert (
                connection.exec_driver_sql("SELECT version_num FROM alembic_version").all()
                == main_versions
            )
        assert _get_current_db_revision(engine) == _get_head_db_revision(db_uri)
    finally:
        clear_sql_spaces(store)


def test_a_store_with_spaces_off_touches_nothing_until_used(tmp_path: Path) -> None:
    db_uri = f"sqlite:///{tmp_path / 'off.db'}"
    store = SqlSpaceStore(db_uri, maintain=False)
    assert not (tmp_path / "off.db").exists()
    assert store.get("f" * 32) is None
    assert "spaces_spaces" in inspect(get_or_create_engine(db_uri)).get_table_names()


@pytest.mark.parametrize(
    "uri",
    [
        "postgresql+psycopg://user:s3cret@db.example.com:5432/omnigent",
        "postgresql+psycopg://user@db.example.com:5432/omnigent?password=s3cret&sslmode=require",
    ],
)
def test_the_location_never_shows_the_password(uri: str) -> None:
    store = SqlSpaceStore(uri)
    assert store.storage_location == "postgresql+psycopg://user@db.example.com:5432/omnigent"


def test_a_file_is_kept_in_pieces_below_the_column_limit(sql_store: SqlSpaceStore) -> None:
    files = sql_store.space_files(sql_store.create(ALICE, "Board").id)
    files.mkdirs("code")
    files.create_json("code/page.json", {"html": "x" * (5 * CHUNK_BYTES)})
    with sql_store._reads("test_pieces") as session:
        sizes = session.execute(select(func.length(SqlSpaceChunk.data))).scalars().all()
    assert len(sizes) == 6 and max(sizes) == CHUNK_BYTES


def test_a_file_missing_a_piece_is_corrupt(sql_store: SqlSpaceStore) -> None:
    files = sql_store.space_files(sql_store.create(ALICE, "Board").id)
    files.mkdirs("code")
    files.create_json("code/page.json", {"html": "x" * (2 * CHUNK_BYTES)})
    with sql_store._writes("test_damage") as session:
        session.execute(delete(SqlSpaceChunk).where(SqlSpaceChunk.seq == 1))
    with pytest.raises(CorruptData):
        files.read_json("code/page.json")


def test_a_deleted_tree_goes_at_once_and_its_rows_a_bounded_number_at_a_time(
    sql_store: SqlSpaceStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    space = sql_store.create(ALICE, "Board")
    files = sql_store.space_files(space.id)
    for record in range(6):
        files.mkdirs(f"data/cards/c{record}/s00000002")
        for revision in range(4):
            files.create_json(f"data/cards/c{record}/{revision:08d}.json", {"n": revision})
    files.create_json("data/cards/c0/s00000002/00001001.json", {"n": 1001})
    entries_before = _rows(sql_store, SqlSpaceEntry)

    monkeypatch.setattr(sql_module, "TRASH_ROWS_PER_CALL", 10)
    files.delete_tree("data/cards")
    # Gone at once, though most of its rows remain until later steps remove them.
    assert files.list_paths("data") == []
    with pytest.raises(NotFound):
        files.read_json("data/cards/c1/00000001.json")
    assert _rows(sql_store, SqlSpaceEntry) > entries_before - 15

    steps = 0
    while sql_store._drain_trash():
        steps += 1
        assert steps < 50
    assert steps > 2
    # Only the space's root and data/ are left, and no piece of a removed file.
    assert _rows(sql_store, SqlSpaceEntry) == 2
    assert _rows(sql_store, SqlSpaceChunk) == 0
    assert _rows(sql_store, SqlSpaceTrash) == 0


def test_deletion_racing_renames_and_writes_leaves_nothing_behind(
    sql_store: SqlSpaceStore,
) -> None:
    for trial in range(4):
        space = sql_store.create(ALICE, "Board")
        files = sql_store.space_files(space.id)
        start = threading.Barrier(13)
        failures: list[BaseException] = []

        def rename(
            number: int, space_id: str = space.id, barrier=start, failures=failures
        ) -> None:
            barrier.wait()
            try:
                sql_store.rename(space_id, f"Name {number}")
            except BaseException as exc:
                failures.append(exc)

        def write(number: int, scope=files, barrier=start, failures=failures) -> None:
            barrier.wait()
            try:
                scope.mkdirs(f"data/cards/c{number}")
                scope.create_json(f"data/cards/c{number}/00000001.json", {"n": number})
            except NotFound:
                pass  # Deleted first: refused, as it should be.
            except BaseException as exc:
                failures.append(exc)

        threads = [threading.Thread(target=rename, args=(n,)) for n in range(6)]
        threads += [threading.Thread(target=write, args=(n,)) for n in range(6)]
        for thread in threads:
            thread.start()
        start.wait()
        sql_store.delete(space.id)
        for thread in threads:
            thread.join()
        assert failures == [], (trial, failures)
        assert sql_store.get(space.id) is None
    while sql_store._drain_trash():
        pass
    assert _rows(sql_store, SqlSpaceEntry) == 0
    assert _rows(sql_store, SqlSpaceChunk) == 0


def test_a_lock_holds_for_its_whole_block_however_long(
    sql_store: SqlSpaceStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No lease runs out under a slow holder: another store on the same database waits."""
    monkeypatch.setattr(sql_module, "EXCLUSIVE_WAIT_S", 0.2)
    space = sql_store.create(ALICE, "Board")
    other = SqlSpaceStore(sql_store._database_uri)
    results: list[bool] = []

    def contend() -> None:
        with other.space_files(space.id).exclusive("record") as held:
            results.append(held)

    with sql_store.space_files(space.id).exclusive("record") as held:
        assert held
        for _ in range(3):
            waiter = threading.Thread(target=contend)
            waiter.start()
            waiter.join()
    assert results == [False, False, False]
    contend()
    assert results[-1] is True


def test_stores_opening_one_sqlite_database_through_a_symlink_share_its_locks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sql_module, "EXCLUSIVE_WAIT_S", 0.2)
    real = tmp_path / "real"
    real.mkdir()
    (tmp_path / "alias").symlink_to(real)
    first = SqlSpaceStore(f"sqlite:///{real / 'spaces.db'}")
    space = first.create(ALICE, "Board")
    second = SqlSpaceStore(f"sqlite:///{tmp_path / 'alias' / 'spaces.db'}")
    results: list[bool] = []

    def contend() -> None:
        with second.space_files(space.id).exclusive("record") as held:
            results.append(held)

    with first.space_files(space.id).exclusive("record") as held:
        assert held
        waiter = threading.Thread(target=contend)
        waiter.start()
        waiter.join()
    assert results == [False]


def test_a_directory_deleted_while_mkdirs_makes_it_is_made_again(
    sql_store: SqlSpaceStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    files = sql_store.space_files(sql_store.create(ALICE, "Board").id)
    files.mkdirs("data")
    real_insert = sql_store._insert_ignore
    removed: list[str] = []

    def insert_then_lose_it(session, model, values):  # type: ignore[no-untyped-def]
        real_insert(session, model, values)
        if not removed:
            # Another writer's deletion lands between the insert and the locking read.
            removed.append(values["name"])
            session.execute(
                delete(SqlSpaceEntry).where(
                    SqlSpaceEntry.parent_id == values["parent_id"],
                    SqlSpaceEntry.name == values["name"],
                )
            )

    monkeypatch.setattr(sql_store, "_insert_ignore", insert_then_lose_it)
    files.mkdirs("data/cards")
    assert removed == ["cards"]
    assert files.list_paths("data") == ["cards"]


def test_other_databases_are_refused_before_anything_is_created() -> None:
    store = SqlSpaceStore("mysql+pymysql://user@db.example.com/omnigent")
    with pytest.raises(RuntimeError, match="PostgreSQL and SQLite"):
        store.get("f" * 32)


def test_another_store_on_the_same_database_sees_the_same_spaces(db_uri: str) -> None:
    first = SqlSpaceStore(db_uri)
    try:
        created = first.create(ALICE, "Board")
        first.space_files(created.id).mkdirs("code")
        second = SqlSpaceStore(db_uri)
        assert second.get(created.id) == created
        assert second.space_files(created.id).list_paths("code") == []
    finally:
        clear_sql_spaces(first)


def test_the_server_config_chooses_the_store(tmp_path: Path) -> None:
    import click

    from omnigent.cli import _create_space_store

    database = f"sqlite:///{tmp_path / 'chosen.db'}"
    files = _create_space_store({}, None, str(tmp_path / "spaces"), database_uri=database)
    assert isinstance(files, LocalSpaceStore)
    chosen = _create_space_store({"space_store": "database"}, None, database_uri=database)
    assert isinstance(chosen, SqlSpaceStore) and chosen.storage_location == database
    defaulted = _create_space_store({}, None, database_uri=database, default_kind="database")
    assert isinstance(defaulted, SqlSpaceStore)
    explicit = _create_space_store(
        {"space_store": "files"}, None, str(tmp_path / "spaces"), default_kind="database"
    )
    assert isinstance(explicit, LocalSpaceStore)
    with pytest.raises(click.ClickException, match="space_store must be"):
        _create_space_store({"space_store": "s3"}, None, database_uri=database)
    with pytest.raises(click.ClickException, match="needs the server's database"):
        _create_space_store({"space_store": "database"}, None)

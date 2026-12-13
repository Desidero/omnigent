"""Unit tests for the web UI asset archive (``omnigent.server.web_ui_archive``)."""

from __future__ import annotations

import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from omnigent.server import web_ui_archive
from omnigent.server.web_ui_archive import archive_web_ui_assets, web_build_id

DAY = 86_400.0


def _build(root: Path, name: str, assets: dict[str, str]) -> Path:
    """Write a fake built web UI with *assets* under ``assets/``."""
    dist = root / name
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(f"<!doctype html><title>{name}</title>")
    for asset, body in assets.items():
        (dist / "assets" / asset).write_text(body)
    return dist


def _archive(dist: Path, archive: Path, now: float, keep_builds: int = 3, keep_days: int = 7):
    build_id = web_build_id(dist)
    assert build_id is not None
    return build_id, archive_web_ui_assets(
        dist, archive, build_id=build_id, keep_builds=keep_builds, keep_days=keep_days, now=now
    )


def test_build_id_follows_shell_and_asset_names(tmp_path: Path) -> None:
    first = _build(tmp_path, "a", {"index-A1.js": "a"})
    same = _build(tmp_path, "b", {"index-A1.js": "a"})
    (same / "index.html").write_text((first / "index.html").read_text())
    renamed = _build(tmp_path, "c", {"index-B2.js": "a"})
    (renamed / "index.html").write_text((first / "index.html").read_text())

    assert web_build_id(first) == web_build_id(same)
    assert web_build_id(first) != web_build_id(renamed)
    assert web_build_id(tmp_path / "missing") is None


def test_copies_assets_and_records_the_build(tmp_path: Path) -> None:
    dist = _build(tmp_path, "dist", {"index-A1.js": "entry", "panel-P1.js": "panel"})
    (dist / "assets" / "nested").mkdir()
    archive = tmp_path / "archive"

    build_id, served = _archive(dist, archive, now=1_000.0)

    assert served == archive / "assets"
    assert sorted(p.name for p in served.iterdir()) == ["index-A1.js", "panel-P1.js"]
    assert (served / "panel-P1.js").read_text() == "panel"
    if os.name == "posix":
        assert oct((served / "panel-P1.js").stat().st_mode & 0o777) == oct(0o644)
    manifest = json.loads((archive / "builds" / f"{build_id}.json").read_text())
    assert manifest == {"started_at": 1_000.0, "assets": ["index-A1.js", "panel-P1.js"]}
    # Starting the same build again keeps its first start.
    assert _archive(dist, archive, now=2_000.0)[1] == served
    assert sorted(p.name for p in (archive / "builds").iterdir()) == [f"{build_id}.json"]
    restarted = json.loads((archive / "builds" / f"{build_id}.json").read_text())
    assert restarted["started_at"] == 1_000.0


@pytest.mark.skipif(os.name != "posix", reason="needs symlinks")
def test_replaces_a_symlink_with_the_real_file(tmp_path: Path) -> None:
    dist = _build(tmp_path, "dist", {"index-A1.js": "entry"})
    archive = tmp_path / "archive"
    (archive / "assets").mkdir(parents=True)
    secret = tmp_path / "secret.txt"
    secret.write_text("secret")
    (archive / "assets" / "index-A1.js").symlink_to(secret)

    _archive(dist, archive, now=1_000.0)

    copied = archive / "assets" / "index-A1.js"
    assert not copied.is_symlink()
    assert copied.read_text() == "entry"
    assert secret.read_text() == "secret"


def test_prunes_by_build_count_and_age_but_keeps_shared_assets(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    starts = [0.0, 1 * DAY, 2 * DAY, 20 * DAY]
    ids = []
    for index, start in enumerate(starts):
        dist = _build(tmp_path, f"b{index}", {"shared-S.js": "s", f"only-{index}.js": str(index)})
        ids.append(_archive(dist, archive, now=start, keep_builds=2, keep_days=7)[0])

    # b3 is current and b2 the next newest; b1 was replaced (by b2) 18 days ago, b0 longer.
    kept = sorted(p.stem for p in (archive / "builds").iterdir())
    assert kept == sorted(ids[2:])
    names = sorted(p.name for p in (archive / "assets").iterdir())
    assert names == ["only-2.js", "only-3.js", "shared-S.js"]


def test_keeps_a_build_replaced_within_keep_days(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    ids = []
    for index, start in enumerate([0.0, 1 * DAY, 11 * DAY, 12 * DAY]):
        dist = _build(tmp_path, f"b{index}", {f"only-{index}.js": str(index)})
        ids.append(_archive(dist, archive, now=start, keep_builds=1, keep_days=7)[0])

    # Count alone keeps only b3; b2 and b1 were replaced less than 7 days ago, b0 11 days ago.
    assert sorted(p.stem for p in (archive / "builds").iterdir()) == sorted(ids[1:])


def test_prune_removes_only_files_the_archive_writes(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    _archive(_build(tmp_path, "old", {"old-O.js": "o"}), archive, now=0.0)
    _archive(_build(tmp_path, "mid", {"mid-M.js": "m"}), archive, now=DAY)
    assets = archive / "assets"
    (assets / ".old-O.js.abc123.tmp").write_text("left by a crash")
    (assets / "~notes").write_text("not ours")
    (assets / "README").write_text("not ours either")
    (assets / "nested").mkdir()

    _archive(_build(tmp_path, "new", {"_virtual-N.js": "n"}), archive, now=30 * DAY, keep_builds=1)

    names = sorted(p.name for p in assets.iterdir())
    assert names == ["README", "_virtual-N.js", "mid-M.js", "nested", "~notes"]


@pytest.mark.skipif(os.name != "posix", reason="needs symlinks")
def test_refuses_a_symlinked_assets_directory(tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "keep-K.js").write_text("unrelated")
    archive = tmp_path / "archive"
    archive.mkdir()
    (archive / "assets").symlink_to(elsewhere, target_is_directory=True)

    _, served = _archive(_build(tmp_path, "dist", {"index-A1.js": "a"}), archive, now=0.0)

    assert served is None
    assert sorted(p.name for p in elsewhere.iterdir()) == ["keep-K.js"]


def test_servers_starting_together_keep_each_others_builds(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    dists = [_build(tmp_path, f"b{i}", {f"only-{i}.js": str(i)}) for i in range(4)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda dist: _archive(dist, archive, now=0.0), dists))

    assert all(served == archive / "assets" for _, served in results)
    assert len(list((archive / "builds").iterdir())) == 4
    assert sorted(p.name for p in (archive / "assets").iterdir()) == [
        f"only-{i}.js" for i in range(4)
    ]


def test_a_failed_prune_still_serves_the_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def refuse(*_args: object) -> int:
        raise PermissionError("owned by another user")

    monkeypatch.setattr(web_ui_archive, "_prune", refuse)

    _, served = _archive(_build(tmp_path, "dist", {"a-1.js": "a"}), tmp_path / "a", now=0.0)

    assert served == tmp_path / "a" / "assets"
    assert (served / "a-1.js").read_text() == "a"
    assert "could not prune" in caplog.text


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs POSIX permissions")
def test_a_manifest_that_cant_be_read_now_keeps_its_files(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    old_id, _ = _archive(_build(tmp_path, "old", {"old-O.js": "o"}), archive, now=0.0)
    _archive(_build(tmp_path, "mid", {"mid-M.js": "m"}), archive, now=DAY)
    manifest = archive / "builds" / f"{old_id}.json"
    manifest.chmod(0o000)
    try:
        _, served = _archive(
            _build(tmp_path, "new", {"new-N.js": "n"}), archive, now=30 * DAY, keep_builds=1
        )
    finally:
        manifest.chmod(0o644)

    assert served == archive / "assets"
    assert (served / "old-O.js").exists()
    assert manifest.exists()


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs POSIX permissions")
def test_a_read_only_archive_still_serves_what_it_holds(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    _archive(_build(tmp_path, "old", {"old-O.js": "o"}), archive, now=0.0)
    for directory in (archive, archive / "assets", archive / "builds"):
        directory.chmod(0o500)
    try:
        _, served = _archive(_build(tmp_path, "new", {"new-N.js": "n"}), archive, now=DAY)
    finally:
        for directory in (archive, archive / "assets", archive / "builds"):
            directory.chmod(0o700)

    assert served == archive / "assets"
    assert (served / "old-O.js").read_text() == "o"


def test_a_build_with_a_non_finite_start_or_bad_bytes_is_dropped(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    (archive / "builds").mkdir(parents=True)
    (archive / "builds" / "forever.json").write_text('{"started_at": Infinity, "assets": []}')
    (archive / "builds" / "garbled.json").write_bytes(b"\xff\xfe{")

    build_id, _ = _archive(_build(tmp_path, "dist", {"a-1.js": "a"}), archive, now=0.0)

    assert [p.stem for p in (archive / "builds").iterdir()] == [build_id]


def test_prune_keeps_a_file_whose_name_a_kept_build_lists_in_another_case(
    tmp_path: Path,
) -> None:
    archive = tmp_path / "archive"
    old_id, _ = _archive(_build(tmp_path, "old", {"Panel-A.js": "p"}), archive, now=0.0)
    new_dist = _build(tmp_path, "new", {"panel-A.js": "p"})
    _archive(new_dist, archive, now=DAY, keep_builds=1)
    _, served = _archive(new_dist, archive, now=30 * DAY, keep_builds=1)

    assert served is not None
    assert not (archive / "builds" / f"{old_id}.json").exists()
    assert (served / "panel-A.js").exists()
    assert (served / "Panel-A.js").exists()


def test_malformed_manifest_is_dropped(tmp_path: Path) -> None:
    archive = tmp_path / "archive"
    (archive / "builds").mkdir(parents=True)
    (archive / "builds" / "broken.json").write_text("{not json")

    build_id, _ = _archive(_build(tmp_path, "dist", {"a-1.js": "a"}), archive, now=0.0)

    assert [p.stem for p in (archive / "builds").iterdir()] == [build_id]


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs POSIX permissions")
def test_unwritable_archive_turns_itself_off(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    dist = _build(tmp_path, "dist", {"index-A1.js": "entry"})
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0o500)
    try:
        _, served = _archive(dist, locked / "archive", now=0.0)
    finally:
        locked.chmod(0o700)

    assert served is None
    assert "serving the current build only" in caplog.text

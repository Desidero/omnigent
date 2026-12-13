"""Keep earlier web UI builds' hashed assets, so tabs opened before an upgrade still load.

A page keeps running the bundle it loaded. Its lazy chunks are content-hashed
files under ``assets/``, and a new build no longer ships the old ones. With an
archive directory configured, each server start copies the current build's
assets into ``<archive>/assets/`` and records the build in
``<archive>/builds/<build id>.json``; the static mount serves an asset missing
from the current build from there. Hashed names make the copy idempotent, so
several servers can share one archive; a lock file serializes their updates.

Layout::

    <archive>/assets/<hashed file>      # flat, regular files only
    <archive>/builds/<build id>.json    # {"started_at": <first start, epoch s>, "assets": [...]}
    <archive>/.lock
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

from filelock import FileLock, Timeout

logger = logging.getLogger(__name__)

ASSETS_DIRNAME = "assets"
BUILDS_DIRNAME = "builds"
#: One path segment of an emitted asset name, e.g. ``index-AbCd1234.js``; no dot segments.
SAFE_ASSET_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]*\Z")
#: A temporary file :func:`_write_atomic` left behind, e.g. after a crash.
_TEMP_NAME = re.compile(r"\.[A-Za-z0-9_][A-Za-z0-9._-]*\.tmp\Z")
#: How long a start waits for another server's archive update.
LOCK_TIMEOUT_SECONDS = 120


def _asset_names(assets_dir: Path) -> list[str]:
    """Names of the files directly under *assets_dir* that may be archived and served."""
    return sorted(
        entry.name
        for entry in os.scandir(assets_dir)
        if SAFE_ASSET_NAME.match(entry.name) and entry.is_file()
    )


def _is_plain_dir(path: Path) -> bool:
    """Whether *path* is a directory itself, not a link or junction to one."""
    try:
        return path.is_dir() and not path.is_symlink() and not path.is_junction()
    except OSError:
        return False


def web_build_id(dist: Path) -> str | None:
    """Identify a web UI build by its shell and asset names.

    :param dist: Built web UI directory holding ``index.html`` and ``assets/``.
    :returns: A short hex id, e.g. ``"3f9a0c2b7d1e4a56"``, or ``None`` when the
        build can't be read.
    """
    try:
        digest = hashlib.sha256((dist / "index.html").read_bytes())
        assets_dir = dist / ASSETS_DIRNAME
        names = _asset_names(assets_dir) if assets_dir.is_dir() else []
    except OSError:
        return None
    for name in names:
        digest.update(b"\0" + name.encode())
    return digest.hexdigest()[:16]


def _write_atomic(target: Path, content: bytes | Path) -> None:
    """Write *content* (bytes, or a file to copy) to *target* through a renamed temporary file."""
    fd, temp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            if isinstance(content, Path):
                with content.open("rb") as source:
                    shutil.copyfileobj(source, handle)
            else:
                handle.write(content)
        os.chmod(temp_name, 0o644)  # mkstemp makes it owner-only
        os.replace(temp_name, target)
    except BaseException:
        Path(temp_name).unlink(missing_ok=True)
        raise


def _read_build(manifest: Path) -> tuple[float, set[str]] | None:
    """A build manifest's start time and asset names, or ``None`` if it is malformed.

    :raises OSError: The manifest can't be read now; it may be fine later.
    """
    raw = manifest.read_bytes()
    try:
        data = json.loads(raw.decode("utf-8"))
        started_at = float(data["started_at"])
        assets = {name for name in data["assets"] if isinstance(name, str)}
    except (ValueError, KeyError, TypeError, OverflowError):
        return None
    return (started_at, assets) if math.isfinite(started_at) else None


def _prune(archive: Path, current: str, keep_builds: int, keep_days: int, now: float) -> int:
    """Drop builds past retention, and the assets they listed that no kept build lists.

    A build is kept while it is the current one, one of the *keep_builds* newest,
    or replaced by a newer build (its first start) less than *keep_days* ago.
    Files no manifest ever listed are left alone.

    :returns: How many builds the archive keeps.
    """
    builds_dir = archive / BUILDS_DIRNAME
    builds: list[tuple[float, str, set[str]]] = []
    for manifest in builds_dir.glob("*.json"):
        build = _read_build(manifest)
        if build is None:
            logger.info("dropping malformed web UI build manifest %s", manifest)
            manifest.unlink(missing_ok=True)
            continue
        builds.append((build[0], manifest.stem, build[1]))
    builds.sort(key=lambda build: build[0], reverse=True)

    kept_assets: set[str] = set()
    dropped: list[tuple[str, set[str]]] = []
    replaced_at: float | None = None
    for index, (started_at, build_id, assets) in enumerate(builds):
        recent = replaced_at is None or now - replaced_at < keep_days * 86_400
        if build_id == current or index < keep_builds or recent:
            kept_assets |= assets
        else:
            dropped.append((build_id, assets))
        replaced_at = started_at

    assets_dir = archive / ASSETS_DIRNAME
    # On a case-insensitive filesystem, names differing only in case are one file.
    kept_folded = {name.casefold() for name in kept_assets}
    for build_id, assets in dropped:
        for name in assets - kept_assets:
            if SAFE_ASSET_NAME.match(name) and name.casefold() not in kept_folded:
                (assets_dir / name).unlink(missing_ok=True)
        (builds_dir / f"{build_id}.json").unlink(missing_ok=True)
    # A write interrupted by a crash leaves its temporary file.
    for directory in (assets_dir, builds_dir):
        for entry in os.scandir(directory):
            if _TEMP_NAME.match(entry.name) and entry.is_file(follow_symlinks=False):
                Path(entry.path).unlink(missing_ok=True)
    return len(builds) - len(dropped)


def archive_web_ui_assets(
    dist: Path,
    archive: Path,
    *,
    build_id: str,
    keep_builds: int,
    keep_days: int,
    now: float | None = None,
) -> Path | None:
    """Add the current build's assets to *archive* and prune builds past retention.

    Any failure (an unwritable or missing directory, a full disk) logs a warning
    and leaves the server serving only the current build, as without an archive.

    :param dist: Built web UI directory, e.g. the packaged ``static/web-ui``.
    :param archive: Archive root, e.g. ``Path("/data/web-ui-assets")``.
    :param build_id: The current build's :func:`web_build_id`.
    :param keep_builds: Most recently started builds always kept, e.g. ``3``.
    :param keep_days: Days a build is kept after a newer one replaced it, e.g. ``7``.
    :param now: Current epoch seconds; defaults to :func:`time.time`.
    :returns: The archive's ``assets`` directory to serve from, or ``None``.
    """
    now = time.time() if now is None else now
    assets_dir = archive / ASSETS_DIRNAME
    builds_dir = archive / BUILDS_DIRNAME
    try:
        source_dir = dist / ASSETS_DIRNAME
        names = _asset_names(source_dir) if source_dir.is_dir() else []
        archive.mkdir(parents=True, exist_ok=True)
        with FileLock(archive / ".lock", timeout=LOCK_TIMEOUT_SECONDS):
            for directory in (assets_dir, builds_dir):
                directory.mkdir(exist_ok=True)
                if not _is_plain_dir(directory):
                    raise OSError(f"{directory} is not a plain directory")
            for name in names:
                target = assets_dir / name
                # Same hashed name, same bytes: an archived regular file needs no copy.
                if target.is_symlink() or not target.is_file():
                    _write_atomic(target, source_dir / name)
            manifest_path = builds_dir / f"{build_id}.json"
            known = _read_build(manifest_path) if manifest_path.exists() else None
            manifest = {"started_at": now if known is None else known[0], "assets": names}
            _write_atomic(manifest_path, json.dumps(manifest).encode())
            try:
                kept = _prune(archive, build_id, keep_builds, keep_days, now)
            except OSError as exc:
                # Every build is still there to serve; the next start prunes again.
                logger.warning("could not prune web UI asset archive %s: %s", archive, exc)
                kept = -1
    except (OSError, Timeout) as exc:
        if _is_plain_dir(assets_dir):
            # A read-only mount, a full disk or a busy lock: still serve what it holds.
            logger.warning("could not update web UI asset archive %s: %s", archive, exc)
            return assets_dir
        logger.warning(
            "web UI asset archive %s is unusable (%s); serving the current build only",
            archive,
            exc,
        )
        return None
    if kept >= 0:
        logger.info("web UI asset archive %s: build %s, %d builds kept", archive, build_id, kept)
    return assets_dir

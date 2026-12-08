"""Safe extraction for the Databricks Apps web UI archive."""

from __future__ import annotations

import gzip
import tarfile
import zlib
from pathlib import Path

try:
    from lzma import LZMAError
except ImportError:  # Without lzma, tarfile refuses .tar.xz with a TarError.

    class LZMAError(Exception):  # type: ignore[no-redef]
        """Stands in for lzma's error, which this Python can't raise."""


# These bounds apply after decompression. The compressed archive is separately
# checked against Databricks Apps' 10 MB source-file limit by deploy.py.
MAX_MEMBERS = 4096
MAX_MEMBER_BYTES = 10 * 1024 * 1024
MAX_EXTRACTED_BYTES = 100 * 1024 * 1024

# Archive name suffix -> tarfile read mode. deploy.py ships ``.tar.xz``;
# ``.tar.gz`` is what earlier deploys shipped.
_READ_MODES = {".xz": "r:xz", ".gz": "r:gz"}
# What a damaged compressed stream raises while it is read.
_DAMAGED_STREAM_ERRORS = (EOFError, LZMAError, zlib.error, gzip.BadGzipFile)


def extract_web_ui_archive(archive: Path, destination: Path) -> None:
    """Safely extract a bounded web UI archive into ``destination``.

    :raises ValueError: For an archive of another type, a damaged compressed
        stream, or one past the bounds above.
    :raises tarfile.TarError: For a member the data filter refuses.
    """
    mode = _READ_MODES.get(archive.suffix)
    if mode is None:
        raise ValueError(f"unsupported web UI archive {archive.name}")
    try:
        _extract_bounded(archive, mode, destination)
    except _DAMAGED_STREAM_ERRORS as exc:
        raise ValueError(f"damaged web UI archive {archive.name}: {exc}") from exc


def _extract_bounded(archive: Path, mode: str, destination: Path) -> None:
    with tarfile.open(archive, mode) as tar:
        members = []
        total_size = 0
        # Iterate headers and validate each one before advancing over its data.
        # This rejects a single large member before reading its compressed body.
        for member in tar:
            members.append(member)
            if len(members) > MAX_MEMBERS:
                raise ValueError(f"archive has too many members ({len(members)})")
            if member.isfile():
                if member.size < 0 or member.size > MAX_MEMBER_BYTES:
                    raise ValueError("archive contains a file over the 10 MB limit")
                total_size += member.size
                if total_size > MAX_EXTRACTED_BYTES:
                    raise ValueError("archive expands beyond the web UI size limit")
        # The data filter rejects absolute paths, traversal, links, and special
        # files that could escape or mutate state outside the extraction root.
        tar.extractall(destination, members=members, filter="data")

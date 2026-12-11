"""Front-door bearer for sandbox hosts behind an authenticating reverse proxy.

The launcher writes the owner's short-lived bearer into a private sandbox file
(named by ``OMNIGENT_PROXY_BEARER_FILE``) and refreshes it on start, resume, and
keepalive, so the host and its runners get past the proxy (e.g. Databricks Apps).
While the host is connected, the server also pushes a renewed bearer over the
host tunnel (``host.proxy_bearer``), which the host writes with
:func:`write_proxy_bearer`.
"""

from __future__ import annotations

import contextlib
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

PROXY_BEARER_FILE_ENV_VAR = "OMNIGENT_PROXY_BEARER_FILE"
#: The only server the bearer may be sent to, set next to the file by the launcher.
PROXY_BEARER_SERVER_URL_ENV_VAR = "OMNIGENT_PROXY_BEARER_SERVER_URL"


def proxy_bearer_configured() -> bool:
    """Whether this process was launched with a proxy-bearer file."""
    return bool(os.environ.get(PROXY_BEARER_FILE_ENV_VAR, "").strip())


def _normalize_url(url: str) -> str:
    parts = urlsplit(url.strip())
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}{parts.path.rstrip('/')}"


def proxy_bearer_allowed_for(server_url: str) -> bool:
    """Whether the bearer may be sent to *server_url* (the launcher-configured server)."""
    allowed = os.environ.get(PROXY_BEARER_SERVER_URL_ENV_VAR, "").strip()
    return bool(allowed) and _normalize_url(allowed) == _normalize_url(server_url)


def read_proxy_bearer(server_url: str | None = None) -> str | None:
    """Return the current proxy bearer, or ``None`` when unset or unreadable.

    :param server_url: The server the caller is about to call, e.g.
        ``"https://omnigent.example.com"``. When given, the bearer is returned
        only if it matches the launcher-configured server, so the owner's token
        is never sent anywhere else. ``None`` is for the host's own server calls.
    """
    path = os.environ.get(PROXY_BEARER_FILE_ENV_VAR, "").strip()
    if not path:
        return None
    if server_url is not None and not proxy_bearer_allowed_for(server_url):
        return None
    return read_proxy_bearer_file(path)


def read_proxy_bearer_file(path: str) -> str | None:
    """Return the bearer stored at *path*, or ``None`` when absent or unreadable.

    :param path: A proxy-bearer file, e.g. ``"/home/user/.omnigent/proxy-bearer"``.
    """
    try:
        token = Path(path).read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return token or None


def proxy_bearer_headers(path: str | None) -> dict[str, str]:
    """The ``Authorization`` header carrying the bearer stored at *path*, or ``{}``.

    :param path: A proxy-bearer file from :func:`proxy_bearer_file_for`, or ``None``.
    """
    bearer = read_proxy_bearer_file(path) if path else None
    return {"Authorization": f"Bearer {bearer}"} if bearer else {}


def proxy_bearer_file_for(server_url: str) -> str | None:
    """The proxy-bearer file path to present to *server_url*, or ``None``.

    For helpers that run outside the host's environment (git's credential helper,
    the Databricks broker command): they keep the path, not the bearer, and read
    the file on every call so they always send the current one.

    :param server_url: The server the helper calls, e.g. ``"https://omnigent.example.com"``.
    """
    path = os.environ.get(PROXY_BEARER_FILE_ENV_VAR, "").strip()
    if not path or not proxy_bearer_allowed_for(server_url):
        return None
    return path


def write_proxy_bearer(token: str) -> bool:
    """Atomically replace this process's proxy-bearer file with *token* (mode 600).

    :param token: The renewed bearer.
    :returns: ``False`` when no proxy-bearer file is configured, the token is
        empty, or the write failed; the previous file is then left intact.
    """
    path = os.environ.get(PROXY_BEARER_FILE_ENV_VAR, "").strip()
    token = token.strip()
    if not path or not token:
        return False
    target = Path(path)
    temporary: str | None = None
    try:
        # mkstemp creates the file 0600, so the bearer is never readable by others.
        fd, temporary = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.")
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(token)
        os.replace(temporary, target)
        temporary = None
    except OSError:
        return False
    finally:
        if temporary is not None:
            with contextlib.suppress(OSError):
                os.unlink(temporary)
    return True

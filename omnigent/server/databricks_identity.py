"""Resolve a user's Databricks access token for the credential broker.

Bridges the connection store and the Databricks OAuth client: reads the stored
connection and transparently refreshes an expired access token, so the broker
always vends a currently-valid token together with its workspace host (needed to
build the Unity Gateway MCP URL). Mirrors :mod:`omnigent.server.github_identity`.
See ``designs/DATABRICKS_CONNECT.md``.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import threading
import time
from collections.abc import AsyncIterator

from omnigent.connections.databricks import DatabricksConnectionStore
from omnigent.db.utils import now_epoch
from omnigent.db.workspace_cache import WorkspaceScopedCache
from omnigent.onboarding.sandboxes.base import OwnerCredentialMissingError
from omnigent.server.databricks_app import DatabricksAppError, DatabricksTokenRejected
from omnigent.server.databricks_app_client import DatabricksAppClient

_logger = logging.getLogger(__name__)

RECONNECT_MESSAGE = (
    "Reconnect Databricks: your Databricks connection has expired or was revoked, so "
    "this server can no longer act as you. Open Settings → Connections → Databricks, "
    "connect again, then try again."
)

# How long a rejected refresh token is not sent again; requests queued behind the
# rejected refresh fail at once instead of each repeating it.
_REJECTED_REFRESH_TTL_S = 60.0
_REFRESH_LOCK_POLL_S = 0.05

# One refresh at a time per user. Owner resolvers run on private event loops in
# worker threads, so the lock is a thread lock, polled without blocking a loop.
_refresh_locks: WorkspaceScopedCache[str, threading.Lock] = WorkspaceScopedCache()
# user id -> (digest of the refresh token the workspace rejected, when).
_rejected_refreshes: WorkspaceScopedCache[str, tuple[str, float]] = WorkspaceScopedCache()


class DatabricksReconnectRequired(OwnerCredentialMissingError):
    """The workspace rejected the stored connection's refresh token.

    Unlike a missing connection, only connecting again helps.
    """


# Refresh a token that expires within this margin so it does not lapse
# mid-launch (or shortly after) inside the sandbox.
_REFRESH_MARGIN_S = 300

# Margin for Databricks Sandbox owner tokens. They double as the in-sandbox
# proxy bearer, refreshed by the keepalive, so keep them valid past one interval.
OWNER_IDENTITY_REFRESH_MARGIN_S = 900


async def resolve_databricks_token(
    user_id: str,
    *,
    store: DatabricksConnectionStore,
    client: DatabricksAppClient,
    refresh_margin_s: int = _REFRESH_MARGIN_S,
    raise_on_rejected_refresh: bool = False,
) -> tuple[str, str] | None:
    """Resolve a valid ``(access_token, workspace_host)`` for *user_id*, or ``None``.

    Reads the stored connection and transparently refreshes a token at/near
    expiry (persisting the refresh, workspace-scoped). Concurrent requests for
    one user share a single refresh. Best-effort: when the refresh fails for
    another reason than a rejection (the token endpoint is down, say) a token
    that has not expired yet is still returned; otherwise any failure (no
    connection, no refresh token, refresh failed or rejected) returns ``None``.

    :param refresh_margin_s: Refresh when the token expires within this many
        seconds, so the returned token stays valid at least that long.
    :param raise_on_rejected_refresh: Raise :class:`DatabricksReconnectRequired`
        instead of returning ``None`` when the workspace rejects the refresh
        token, so a caller can tell "connect again" from "not connected".
    :raises DatabricksReconnectRequired: See *raise_on_rejected_refresh*.
    """
    connection = await _run_sync(store.get, user_id, with_tokens=True)
    if connection is None or not connection.access_token or not connection.workspace_host:
        return None
    if not _expires_within(connection.token_expires_at, refresh_margin_s):
        return connection.access_token, connection.workspace_host
    async with _refresh_lock(user_id):
        # Another request may have refreshed while this one waited.
        connection = await _run_sync(store.get, user_id, with_tokens=True)
        if connection is None or not connection.access_token or not connection.workspace_host:
            return None
        workspace_host = connection.workspace_host
        if not _expires_within(connection.token_expires_at, refresh_margin_s):
            return connection.access_token, workspace_host
        still_valid = not _expires_within(connection.token_expires_at, 0)
        if not connection.refresh_token:
            return (connection.access_token, workspace_host) if still_valid else None
        digest = hashlib.sha256(connection.refresh_token.encode()).hexdigest()
        if not _recently_rejected(user_id, digest):
            try:
                refreshed = await client.refresh_token(workspace_host, connection.refresh_token)
            except DatabricksTokenRejected as exc:
                _logger.warning("Databricks token refresh rejected for %s: %s", user_id, exc)
                _rejected_refreshes[user_id] = (digest, time.monotonic())
            except DatabricksAppError as exc:
                _logger.warning("Databricks token refresh failed for %s: %s", user_id, exc)
                return (connection.access_token, workspace_host) if still_valid else None
            else:
                _rejected_refreshes.pop(user_id, None)
                await _run_sync(store.update_tokens, user_id, refreshed)
                return refreshed.access_token, workspace_host
    if raise_on_rejected_refresh:
        raise DatabricksReconnectRequired(RECONNECT_MESSAGE)
    return None


def _expires_within(expires_at: int | None, margin_s: int) -> bool:
    return expires_at is not None and expires_at <= now_epoch() + margin_s


def _recently_rejected(user_id: str, digest: str) -> bool:
    rejected = _rejected_refreshes.get(user_id)
    return (
        rejected is not None
        and rejected[0] == digest
        and time.monotonic() - rejected[1] < _REJECTED_REFRESH_TTL_S
    )


@contextlib.asynccontextmanager
async def _refresh_lock(user_id: str) -> AsyncIterator[None]:
    """Hold *user_id*'s refresh lock, waiting without blocking the event loop."""
    lock = _refresh_locks.setdefault(user_id, threading.Lock())
    while not lock.acquire(blocking=False):
        await asyncio.sleep(_REFRESH_LOCK_POLL_S)
    try:
        yield
    finally:
        lock.release()


async def resolve_databricks_credential(
    user_id: str,
    *,
    store: DatabricksConnectionStore,
    client: DatabricksAppClient,
    refresh_margin_s: int = _REFRESH_MARGIN_S,
    raise_on_rejected_refresh: bool = False,
) -> dict[str, object] | None:
    """Resolve the Databricks broker payload for *user_id*, or ``None``.

    The provider adapter the generic credential broker
    (:mod:`omnigent.server.routes.host_credentials`) calls: returns the vended
    (server-refreshed) access token plus the ``workspace_host`` the sandbox
    needs to target the Unity Gateway, or ``None`` when the owner has not linked
    Databricks. Mirrors
    :func:`omnigent.server.github_identity.resolve_github_credential`.

    :raises DatabricksReconnectRequired: With *raise_on_rejected_refresh*, when
        the workspace rejected the stored refresh token.
    """
    resolved = await resolve_databricks_token(
        user_id,
        store=store,
        client=client,
        refresh_margin_s=refresh_margin_s,
        raise_on_rejected_refresh=raise_on_rejected_refresh,
    )
    if resolved is None:
        return None
    access_token, workspace_host = resolved
    return {"token": access_token, "workspace_host": workspace_host}


async def _run_sync(func, /, *args, **kwargs):
    """Run a synchronous store call off the event loop."""
    return await asyncio.to_thread(lambda: func(*args, **kwargs))

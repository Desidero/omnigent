"""Admin roster routes: list users with their admin state, promote and demote.

Mounted under ``/v1`` for every multi-user auth provider (header, OIDC,
accounts), so the Members page can manage admins whatever the sign-in. Two
sources make a user admin:

- ``config``: the server config's ``admins:`` key or the ``<data_dir>/admins``
  file (:mod:`omnigent.server.admin_list`). Such a user is re-promoted at every
  sign-in, so these routes refuse to demote them.
- ``database``: the ``users.is_admin`` flag, set and cleared here.

Each entry carries ``kind`` and ``admin_source`` so that another kind of
principal or source (a group) can be added without changing these shapes.
"""

from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from omnigent.entities import Account
from omnigent.server.admin_list import AdminList
from omnigent.server.auth import AuthProvider, effective_admin
from omnigent.stores.permission_store import AdminChange, PermissionStore

AdminSource = Literal["config", "database"]

# Users are created when they first reach the server, never by an admin here.
UNKNOWN_USER_MESSAGE = (
    "No user {user_id} on this server. A user appears once they have opened "
    "Omnigent; ask them to open it once, then try again."
)
CONFIG_ADMIN_MESSAGE = (
    "{user_id} is an admin from the server config (the admins: key or the admins "
    "file) and would be made admin again at their next sign-in. Remove them there first."
)
LAST_ADMIN_MESSAGE = (
    "{user_id} is the last admin. Make someone else admin first, so the server "
    "keeps an admin who can manage members."
)


class AdminFlagBody(BaseModel):
    """Body of ``PUT /v1/admin/users/{user_id}/admin``."""

    is_admin: bool


def admin_source(user: Account, admin_list: AdminList) -> AdminSource | None:
    """Name what makes *user* an admin, the config before the database flag.

    :param user: A user row from the permission store.
    :param admin_list: The config and file roster.
    :returns: ``"config"``, ``"database"``, or ``None`` for a non-admin.
    """
    if admin_list.is_admin(user.id):
        return "config"
    return "database" if user.is_admin else None


def roster_entry(user: Account, admin_list: AdminList) -> dict[str, object]:
    """Serialize one user for the roster list.

    :param user: A user row from the permission store.
    :param admin_list: The config and file roster.
    :returns: The entry, e.g. ``{"id": "alice@example.com", "kind": "user",
        "is_admin": True, "admin_source": "config", ...}``.
    """
    source = admin_source(user, admin_list)
    return {
        "id": user.id,
        "kind": "user",
        "is_admin": source is not None,
        "admin_source": source,
        "created_at": user.created_at,
        "last_login_at": user.last_login_at,
        "has_password": user.has_password,
    }


def _error(status_code: int, reason: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"error": message, "reason": reason})


def create_admin_roster_router(
    auth_provider: AuthProvider | None,
    permission_store: PermissionStore,
    admin_list: AdminList,
) -> APIRouter:
    """Build the admin roster router (mounted under ``/v1``).

    :param auth_provider: Resolves the caller; ``None`` refuses every request.
    :param permission_store: Holds the users and their ``is_admin`` flag.
    :param admin_list: The config and file roster, which these routes never edit.
    :returns: The router.
    """
    router = APIRouter()

    async def admin_caller(request: Request) -> str | JSONResponse:
        caller = auth_provider.get_user_id(request) if auth_provider is not None else None
        if caller is None:
            return _error(401, "unauthenticated", "Authentication required.")
        flagged = await asyncio.to_thread(permission_store.is_admin, caller)
        if not effective_admin(flagged or admin_list.is_admin(caller)):
            return _error(403, "admin_only", "Admin privileges required.")
        return caller

    @router.get("/admin/users", response_model=None)
    async def list_roster(
        request: Request,
        limit: int = Query(default=1000, ge=1, le=1000),
    ) -> dict[str, object] | JSONResponse:
        """List users with whether each is admin and why (admin only)."""
        caller = await admin_caller(request)
        if isinstance(caller, JSONResponse):
            return caller
        users = await asyncio.to_thread(permission_store.list_users, limit=limit)
        return {
            "users": [roster_entry(u, admin_list) for u in sorted(users, key=lambda u: u.id)],
            "ignored_admin_entries": sorted(admin_list.group_entries()),
        }

    @router.put("/admin/users/{user_id}/admin", response_model=None)
    async def set_user_admin(
        request: Request, user_id: str, body: AdminFlagBody
    ) -> dict[str, object] | JSONResponse:
        """Promote or demote a known user's database admin flag (admin only)."""
        caller = await admin_caller(request)
        if isinstance(caller, JSONResponse):
            return caller
        if not body.is_admin and admin_list.is_admin(user_id):
            return _error(409, "config_admin", CONFIG_ADMIN_MESSAGE.format(user_id=user_id))
        result = await asyncio.to_thread(permission_store.change_admin, user_id, body.is_admin)
        if result is AdminChange.NOT_FOUND:
            return _error(404, "unknown_user", UNKNOWN_USER_MESSAGE.format(user_id=user_id))
        if result is AdminChange.LAST_ADMIN:
            return _error(409, "last_admin", LAST_ADMIN_MESSAGE.format(user_id=user_id))
        user = await asyncio.to_thread(permission_store.get_user, user_id)
        if user is None:
            return _error(404, "unknown_user", UNKNOWN_USER_MESSAGE.format(user_id=user_id))
        return roster_entry(user, admin_list)

    return router

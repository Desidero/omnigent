"""Catalog and per-user account management for server-side MCP services."""

from __future__ import annotations

import asyncio
from bisect import bisect_right
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from omnigent.server.auth import RESERVED_USER_LOCAL, AuthProvider
from omnigent.server.mcp_registry import (
    McpOAuthHooks,
    McpRegistry,
    McpSignInRequired,
    McpUpstreamError,
)
from omnigent.server.routes._auth_helpers import require_user
from omnigent.server.routes.connections_base import ConnectionError, create_connection_router
from omnigent.stores.credential_store.secret_cipher import SecretTooLargeError


class ConnectMcpToken(BaseModel):
    token: str = Field(min_length=1, max_length=16000, repr=False)


def _sign_in_required(status_code: int, detail: str) -> JSONResponse:
    """A failed test that signing in again can fix; never 401, which signs the caller out."""
    return JSONResponse(
        status_code=status_code, content={"detail": detail, "sign_in_required": True}
    )


def create_mcp_registry_router(
    registry: McpRegistry, auth_provider: AuthProvider | None
) -> APIRouter:
    router = APIRouter()

    def user(request: Request) -> str:
        return require_user(request, auth_provider) or RESERVED_USER_LOCAL

    def service(request: Request, service_id: str):
        try:
            return registry.service(service_id, user(request))
        except ConnectionError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/mcp-registry/services")
    async def catalog(
        request: Request,
        response: Response,
        limit: int = Query(default=50, ge=1, le=100),
        after: str = Query(default="", max_length=64),
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        user_id = user(request)
        data = []
        ids = sorted(entry.id for entry in registry.services.values() if entry.permits(user_id))
        start = bisect_right(ids, after)
        page = ids[start : start + limit]
        for service_id in page:
            entry = registry.services[service_id]
            status, status_detail, workspace_host = await registry.account_status(
                entry, user_id, request.app.state
            )
            connected = status in {"connected", "not_needed"}
            data.append(
                {
                    "id": entry.id,
                    "title": entry.title,
                    "description": entry.description,
                    "icon": entry.icon,
                    "auth": entry.auth,
                    "connected": connected,
                    "tools": entry.tools,
                    "connect_provider": f"mcp-{entry.id}" if entry.oauth else entry.auth,
                    "status": status,
                    "status_detail": status_detail,
                    "workspace_host": workspace_host,
                }
            )
        return {
            "data": data,
            "next_cursor": page[-1] if start + len(page) < len(ids) else None,
        }

    @router.put("/mcp-registry/services/{service_id}/connection")
    async def connect_token(
        request: Request, service_id: str, body: ConnectMcpToken
    ) -> dict[str, bool]:
        entry = service(request, service_id)
        if entry.auth != "bearer" or registry.store is None:
            raise HTTPException(400, "This service does not accept a personal bearer token")
        if any(c.isspace() for c in body.token):
            raise HTTPException(400, "Bearer tokens must not contain whitespace")
        try:
            await asyncio.to_thread(
                registry.store.upsert,
                user(request),
                f"mcp:{entry.id}",
                secret={"access_token": body.token},
                metadata={},
            )
        except SecretTooLargeError as exc:
            raise HTTPException(400, str(exc)) from None
        return {"connected": True}

    @router.delete("/mcp-registry/services/{service_id}/connection")
    async def disconnect(request: Request, service_id: str) -> dict[str, bool]:
        entry = service(request, service_id)
        if entry.auth not in {"oauth", "bearer"} or registry.store is None:
            raise HTTPException(
                400, "Manage the shared provider connection in Sandbox Integrations"
            )
        user_id = user(request)
        await asyncio.to_thread(registry.store.delete, user_id, f"mcp:{entry.id}")
        await asyncio.to_thread(registry.store.delete, user_id, f"mcp-pending:{entry.id}")
        return {"disconnected": True}

    @router.post("/mcp-registry/services/{service_id}/test", response_model=None)
    async def test_connection(request: Request, service_id: str) -> dict[str, Any] | JSONResponse:
        entry = service(request, service_id)
        try:
            tools = await registry.probe(entry.id, user(request), request.app.state)
        except McpSignInRequired as exc:
            return _sign_in_required(400, str(exc))
        except McpUpstreamError as exc:
            if exc.status_code == 401 and entry.auth != "none":
                return _sign_in_required(502, str(exc))
            raise HTTPException(504 if exc.kind == "timeout" else 502, str(exc)) from None
        except ConnectionError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(
                502, "MCP connection failed. Check the account and server configuration."
            ) from exc
        return {"tools": [t.name for t in tools]}

    for entry in registry.services.values():
        if entry.oauth:
            router.include_router(
                create_connection_router(
                    McpOAuthHooks(registry, entry), auth_provider=auth_provider
                )
            )
    return router

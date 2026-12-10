"""Credential reuse and account/operation boundaries for the MCP registry."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from builtins import ExceptionGroup
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from omnigent.server.auth import AuthProvider
from omnigent.server.mcp_registry import (
    McpRegistry,
    McpRegistryConfig,
    McpService,
    McpSignInRequired,
    McpUpstreamError,
)
from omnigent.server.routes.connections_base import ConnectionError
from omnigent.server.routes.mcp_registry import create_mcp_registry_router
from omnigent.stores.credential_store.sqlalchemy_store import CredentialStore
from tests.budgets import budget
from tests.server.test_credential_store import _FakeCipher


def service(**kwargs) -> McpService:
    return McpService.model_validate(
        {
            "id": "tracker",
            "title": "Tracker",
            "url": "https://mcp.example.test/mcp",
            "tools": ["read_ticket"],
            **kwargs,
        }
    )


@pytest.fixture
def registry(db_uri):
    return McpRegistry(
        McpRegistryConfig(services=[service()]), CredentialStore(db_uri, _FakeCipher())
    )


class TestIdentity(AuthProvider):
    __test__ = False

    def get_user_id(self, request):
        return request.headers.get("x-test-user")


@pytest.fixture
def oauth_app(db_uri, monkeypatch):
    monkeypatch.setenv("OMNIGENT_MCP_OAUTH_STATE_SECRET", "test-signing-key-32-characters-long")
    entry = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )
    store = CredentialStore(db_uri, _FakeCipher())
    registry = McpRegistry(McpRegistryConfig(public_url="https://test", services=[entry]), store)
    app = FastAPI()
    app.state.mcp_registry = registry
    app.state.mcp_registry_auth = TestIdentity()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    return app


@pytest.mark.asyncio
async def test_account_connection_is_reusable_and_private(registry):
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as client:
        saved = await client.put(
            "/v1/mcp-registry/services/tracker/connection", json={"token": "private-test-token"}
        )
        assert saved.status_code == 200
        catalog = await client.get("/v1/mcp-registry/services")
        assert catalog.json()["data"][0]["connected"] is True
        assert "private-test-token" not in catalog.text
        other = await client.get("/v1/mcp-registry/services", headers={"x-test-user": "bob"})
        assert other.json()["data"][0]["connected"] is False
        assert await registry.token(service(), "alice", app.state) == "private-test-token"
        with pytest.raises(ConnectionError, match="Connect"):
            await registry.token(service(), "bob", app.state)
        await client.delete("/v1/mcp-registry/services/tracker/connection")
        with pytest.raises(ConnectionError, match="Connect"):
            await registry.token(service(), "alice", app.state)


@pytest.mark.asyncio
async def test_tool_and_service_rules_are_checked_before_credential_resolution(
    registry, monkeypatch
):
    resolve = AsyncMock()
    monkeypatch.setattr(registry, "token", resolve)
    with pytest.raises(ConnectionError, match="not allowed"):
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="delete_ticket")
    registry.services["tracker"] = service(allowed_users=["alice"])
    with pytest.raises(ConnectionError, match="unavailable"):
        await registry.execute("tracker", "bob", SimpleNamespace(), tool="read_ticket")
    resolve.assert_not_awaited()


@pytest.mark.parametrize(
    ("pattern", "tool", "allowed"),
    [
        ("read_ticket", "read_ticket", True),
        ("read_ticket", "read_tickets", False),
        ("read_ticket", "xread_ticket", False),
        ("search_*", "search_issues", True),
        ("search_*", "search_", True),
        ("search_*", "research_issues", False),
        ("search_*", "SEARCH_issues", False),
        ("*_ticket", "read_ticket", True),
        ("*_ticket", "read_ticket_history", False),
        ("get_*_by_id", "get_issue_by_id", True),
        ("get_*_by_id", "get__by_id", True),
        ("get_*_by_id", "get_by_id", False),
        ("get_*_by_id", "get_issue_by_id_and_delete", False),
        ("a*b*c", "a-b-b-c", True),
        ("a*b*c", "a-c-b", False),
        ("ab*ba", "aba", False),
        # Regular-expression syntax in an entry is literal text.
        ("read.*", "read_ticket", False),
        ("read.*", "read.ticket", True),
        ("(read|delete)_*", "delete_ticket", False),
        ("*", "delete_ticket", True),
        ("*", "", True),
    ],
)
def test_allowlist_patterns_are_literal_and_anchored(pattern, tool, allowed):
    assert service(tools=[pattern]).allows_tool(tool) is allowed


def test_any_allowlist_entry_may_admit_a_tool():
    entry = service(tools=["read_ticket", "search_*"])
    assert [entry.allows_tool(t) for t in ("read_ticket", "search_all", "delete_ticket")] == [
        True,
        True,
        False,
    ]
    assert not entry.allows_every_tool
    assert service(tools=["*"]).allows_every_tool


@pytest.mark.parametrize(
    "tools",
    [["*", "read_ticket"], ["read_ticket", "*"], ["search_**"], ["get_?*"], ["get_[a-z]*"]],
)
def test_ambiguous_allowlist_patterns_fail_validation(tools):
    with pytest.raises(ValidationError, match="tools"):
        service(tools=tools)


@pytest.mark.asyncio
async def test_patterns_are_checked_on_every_call_and_filter_discovery(registry, monkeypatch):
    registry.services["tracker"] = service(auth="none", tools=["read_*"])
    resolve = AsyncMock()
    monkeypatch.setattr(registry, "token", resolve)
    with pytest.raises(ConnectionError, match="not allowed"):
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="delete_ticket")
    resolve.assert_not_awaited()

    called = []

    def upstream(request):
        if request.method == "GET":
            return httpx.Response(405)
        if request.method == "DELETE":
            return httpx.Response(200)
        message = json.loads(request.content)
        if "id" not in message:
            return httpx.Response(202)
        if message["method"] == "tools/call":
            called.append(message["params"]["name"])
            result = {"content": [{"type": "text", "text": "ok"}]}
        elif message["method"] == "initialize":
            result = {
                "protocolVersion": "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "pattern-test", "version": "1"},
            }
        else:
            names = ["read_ticket", "read_comment", "delete_ticket"]
            result = {"tools": [{"name": n, "inputSchema": {"type": "object"}} for n in names]}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": message["id"], "result": result})

    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(upstream), **kwargs),
    )
    resolve.return_value = None
    tools = await registry.execute("tracker", "alice", SimpleNamespace())
    assert [tool.name for tool in tools] == ["read_ticket", "read_comment"]
    # A tool that never appeared in a listing is still admitted or refused by name.
    await registry.execute("tracker", "alice", SimpleNamespace(), tool="read_history")
    with pytest.raises(ConnectionError, match="not allowed"):
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="delete_ticket")
    assert called == ["read_history"]


def test_a_registry_file_with_patterns_loads_and_allowing_everything_is_logged(
    db_uri, tmp_path, monkeypatch, caplog
):
    from omnigent.server import mcp_registry

    entries = [
        service(auth="none", tools=["search_*", "read_ticket"]).model_dump(),
        service(id="open", auth="none", tools=["*"]).model_dump(),
    ]
    catalog = tmp_path / "mcp-registry.yaml"
    catalog.write_text(json.dumps({"services": entries}))
    monkeypatch.setenv("OMNIGENT_MCP_REGISTRY", str(catalog))
    monkeypatch.setattr(mcp_registry, "build_secret_cipher", lambda: None)
    with caplog.at_level("WARNING", logger=mcp_registry.__name__):
        registry = mcp_registry.build_mcp_registry_from_env(db_uri)
    assert registry.services["tracker"].tools == ["search_*", "read_ticket"]
    assert [r.getMessage() for r in caplog.records] == [
        "MCP registry service open allows every upstream tool"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "refresh_response", [{}, {"refresh_token": None}, {"refresh_token": "rotated"}]
)
async def test_refresh_is_reused_and_does_not_restore_disconnected_account(
    registry, monkeypatch, refresh_response
):
    entry = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )
    registry.store.upsert(
        "alice",
        "mcp:tracker",
        secret={"access_token": "expired", "refresh_token": "refresh"},
        metadata={"expires_at": 0},
    )
    refresh = AsyncMock(
        side_effect=[
            {"access_token": "fresh-1", "expires_in": 3600, **refresh_response},
            {"access_token": "fresh-2", "expires_in": 3600},
        ]
    )
    monkeypatch.setattr(registry, "exchange", refresh)
    expected_refresh = refresh_response.get("refresh_token") or "refresh"
    for cycle in (1, 2):
        tokens = await asyncio.gather(
            *(registry.token(entry, "alice", SimpleNamespace()) for _ in range(5))
        )
        assert tokens == [f"fresh-{cycle}"] * 5
        assert refresh.await_count == cycle
        assert refresh.await_args.args[1]["refresh_token"] == (
            "refresh" if cycle == 1 else expected_refresh
        )
        saved = registry.store.get("alice", "mcp:tracker", with_secret=True)
        assert saved.secret["refresh_token"] == expected_refresh
        registry.store.update_secret(
            "alice", "mcp:tracker", secret=saved.secret, metadata={"expires_at": 0}
        )

    async def disconnect_during_refresh(*args):
        registry.store.delete("alice", "mcp:tracker")
        return {"access_token": "too-late", "expires_in": 3600}

    monkeypatch.setattr(registry, "exchange", disconnect_during_refresh)
    with pytest.raises(ConnectionError, match="disconnected"):
        await registry.token(entry, "alice", SimpleNamespace())
    assert registry.store.get("alice", "mcp:tracker") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("grant_type", ["authorization_code", "refresh_token"])
async def test_oauth_exchange_requests_json(registry, monkeypatch, grant_type):
    entry = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )

    def exchange(request):
        assert request.headers["accept"] == "application/json"
        assert request.headers["content-type"] == "application/x-www-form-urlencoded"
        assert f"grant_type={grant_type}" in request.content.decode()
        return httpx.Response(200, json={"access_token": "test-token", "token_type": "bearer"})

    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(exchange), **kwargs),
    )
    tokens = await registry.exchange(entry, {"grant_type": grant_type})
    assert tokens["access_token"] == "test-token"


@pytest.mark.parametrize(
    "override",
    [
        {"url": "http://example.test/mcp"},
        {"tools": []},
        {"auth": "oauth"},
        {"unknown": "typo"},
        {"id": "ambiguous__namespace"},
        {"auth": "databricks_profile"},
        {"profile": "work"},
    ],
)
def test_invalid_operator_configuration_fails_early(override):
    with pytest.raises(ValidationError):
        service(**override)


@pytest.mark.parametrize("url", ["http://public.example.test", "https://user:pass@example.test"])
def test_invalid_public_callback_url_is_rejected(url):
    with pytest.raises(ValidationError, match="public_url"):
        McpRegistryConfig(public_url=url, services=[])


def test_env_catalog_uses_the_credential_cipher(db_uri, tmp_path, monkeypatch):
    from omnigent.server import mcp_registry

    monkeypatch.delenv("OMNIGENT_MCP_REGISTRY", raising=False)
    assert mcp_registry.build_mcp_registry_from_env(db_uri) is None

    catalog = tmp_path / "mcp-registry.yaml"
    catalog.write_text(json.dumps({"services": [service().model_dump()]}))
    monkeypatch.setenv("OMNIGENT_MCP_REGISTRY", str(catalog))
    monkeypatch.setattr(mcp_registry, "build_secret_cipher", lambda: None)
    with pytest.raises(ValueError, match="cipher"):
        mcp_registry.build_mcp_registry_from_env(db_uri)

    monkeypatch.setattr(mcp_registry, "build_secret_cipher", _FakeCipher)
    registry = mcp_registry.build_mcp_registry_from_env(db_uri)
    assert isinstance(registry.store, CredentialStore)
    assert list(registry.services) == ["tracker"]


@pytest.mark.asyncio
async def test_existing_provider_resolver_is_reused(registry):
    from omnigent.connections.github import GithubConnectionStore
    from omnigent.server.github_app import GitHubTokenSet

    store = GithubConnectionStore(registry.store.storage_location, _FakeCipher())
    store.upsert(
        "alice",
        github_login="alice-gh",
        github_user_id=1,
        tokens=GitHubTokenSet("github-token", None, None, None, "repo"),
    )
    assert (
        await registry.token(
            service(auth="github"),
            "alice",
            SimpleNamespace(github_store=store, github_client=None),
        )
        == "github-token"
    )


@pytest.mark.asyncio
async def test_profile_service_mints_from_the_server_profile_without_an_account(monkeypatch):
    from omnigent.inner import credential_proxy

    configs, minted = [], []
    release = threading.Event()

    def config(profile):
        configs.append(profile)
        return SimpleNamespace(host="https://workspace.example.test", profile=profile)

    def authenticate(config):
        minted.append(config.profile)
        if len(minted) == 1:
            raise RuntimeError("sdk detail with client_secret=not-for-users")
        if len(minted) == 4:
            release.wait(10)
        return f"profile-token-{len(minted)}"

    monkeypatch.setattr(credential_proxy, "_databricks_config", config)
    monkeypatch.setattr(credential_proxy, "_databricks_authenticate", authenticate)
    entry = service(auth="databricks_profile", profile="work", timeout=1)
    registry = McpRegistry(McpRegistryConfig(services=[entry]), None)
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, None), prefix="/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        catalog = (await client.get("/v1/mcp-registry/services")).json()["data"][0]
        rejected = await client.put(
            "/v1/mcp-registry/services/tracker/connection", json={"token": "pasted"}
        )
    assert (catalog["auth"], catalog["status"], catalog["connected"]) == (
        "databricks_profile",
        "not_needed",
        True,
    )
    assert rejected.status_code == 400
    assert minted == []

    with pytest.raises(ConnectionError, match="databricks auth login --profile work") as failed:
        await registry.token(entry, "local", app.state)
    assert "not-for-users" not in str(failed.value)
    # A failed provider is rebuilt; a healthy one is reused and asks the SDK's cache each time.
    assert await registry.token(entry, "local", app.state) == "profile-token-2"
    assert await registry.token(entry, "local", app.state) == "profile-token-3"
    assert configs == ["work", "work"]
    # A stalled mint fails within the service timeout, and later callers wait on it
    # instead of each parking another thread on the provider.
    mint_threads = []
    mint = registry._mint_profile_token
    monkeypatch.setattr(
        registry, "_mint_profile_token", lambda profile: mint_threads.append(1) or mint(profile)
    )
    for _ in range(2):
        with pytest.raises(ConnectionError, match="could not authenticate"):
            await registry.token(entry, "local", app.state)
    assert mint_threads == [1]
    release.set()


@pytest.mark.parametrize(
    ("env", "accepted"),
    [
        ({"OMNIGENT_LOCAL_SINGLE_USER": "1"}, True),
        ({}, False),
        ({"OMNIGENT_LOCAL_SINGLE_USER": "1", "OMNIGENT_AUTH_ENABLED": "1"}, False),
        ({"OMNIGENT_AUTH_ENABLED": "1"}, False),
    ],
)
def test_profile_service_is_refused_on_a_shared_server(monkeypatch, env, accepted):
    for name in ("OMNIGENT_LOCAL_SINGLE_USER", "OMNIGENT_AUTH_ENABLED", "OMNIGENT_AUTH_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    # allowed_users limits who may use the service; it does not unlock a shared server.
    entry = service(auth="databricks_profile", profile="work", allowed_users=["alice"])
    config = McpRegistryConfig(services=[entry])
    if not accepted:
        with pytest.raises(ValueError, match="only for single-user local servers"):
            McpRegistry(config, None)
        return
    registry = McpRegistry(config, None)
    # Only the server's local user acts as the profile, even when allowed_users names others.
    for user_id in ("bob", "alice"):
        with pytest.raises(ConnectionError, match="unavailable"):
            registry.service("tracker", user_id)


@pytest.mark.asyncio
async def test_http_permission_failure_after_successful_discovery(registry, monkeypatch):
    registry.store.upsert(
        "alice", "mcp:tracker", secret={"access_token": "private-test-token"}, metadata={}
    )
    calls = []

    def upstream(request):
        assert request.headers["authorization"] == "Bearer private-test-token"
        if request.method == "GET":
            return httpx.Response(405)
        if request.method == "DELETE":
            return httpx.Response(200)
        message = json.loads(request.content)
        calls.append(message["method"])
        if "id" not in message:
            return httpx.Response(202)
        if message["method"] == "tools/call":
            return httpx.Response(403, text="insufficient scopes: private-test-token")
        result = (
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "permission-test", "version": "1"},
            }
            if message["method"] == "initialize"
            else {"tools": [{"name": "read_ticket", "inputSchema": {"type": "object"}}]}
        )
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": message["id"], "result": result})

    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(upstream), **kwargs),
    )
    tools = await registry.execute("tracker", "alice", SimpleNamespace())
    assert [tool.name for tool in tools] == ["read_ticket"]
    with pytest.raises(ConnectionError, match="HTTP 403") as failure:
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="read_ticket")
    assert "private-test-token" not in str(failure.value)
    assert calls.count("tools/call") == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_count", [32, 256])
async def test_catalog_allowlist_filtering_has_linear_comparison_cost(monkeypatch, tool_count):
    comparisons = 0

    class CountedName(str):
        __hash__ = str.__hash__

        def __eq__(self, other):
            nonlocal comparisons
            comparisons += 1
            return super().__eq__(other)

    names = [f"tool_{index}" for index in range(tool_count)]
    entry = service(auth="none", tools=list(reversed(names)))
    # Preserve string equality and hashing while counting the filtering work.
    entry.tools = [CountedName(name) for name in [*entry.tools, names[0], "missing"]]
    registry = McpRegistry(McpRegistryConfig(services=[entry]), None)
    pages = {
        None: {"tools": [], "nextCursor": "first"},
        "first": {
            "tools": [
                {"name": name, "inputSchema": {"type": "object"}}
                for name in [*names[: tool_count // 2], "blocked_first"]
            ],
            "nextCursor": "last",
        },
        "last": {
            "tools": [
                {"name": name, "inputSchema": {"type": "object"}}
                for name in ["blocked_last", *names[tool_count // 2 :], names[0]]
            ]
        },
    }
    cursors = []

    def upstream(request):
        if request.method == "GET":
            return httpx.Response(405)
        message = json.loads(request.content)
        if "id" not in message:
            return httpx.Response(202)
        if message["method"] == "initialize":
            result = {
                "protocolVersion": "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "catalog-test", "version": "1"},
            }
        else:
            cursor = message.get("params", {}).get("cursor")
            cursors.append(cursor)
            result = pages[cursor]
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": message["id"], "result": result})

    client_type = httpx.AsyncClient
    # Keep the real registry and MCP client, replacing only the upstream HTTP service.
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(upstream), **kwargs),
    )
    tools = await registry.execute("tracker", "alice", SimpleNamespace())
    assert [tool.name for tool in tools] == [*names, names[0]]
    assert cursors == [None, "first", "last"]
    assert 0 < comparisons <= 3 * tool_count + 10, comparisons

    # A subsequent discovery must use the current allowlist, not a stale index.
    entry.tools = ["blocked_last"]
    updated = await registry.execute("tracker", "alice", SimpleNamespace())
    assert [tool.name for tool in updated] == ["blocked_last"]


@pytest.mark.parametrize(
    "selected,expected",
    [
        (None, {"read_ticket", "delete_ticket"}),
        ([], set()),
        (["read_ticket"], {"read_ticket"}),
        (["read_ticket", "read_ticket", "unlisted"], {"read_ticket"}),
        (["unlisted"], set()),
        (["READ_TICKET"], set()),
    ],
)
def test_tool_matcher_preserves_session_restrictions(selected, expected):
    candidates = ["read_ticket", "delete_ticket", "unlisted", "READ_TICKET", "added"]
    entry = service(tools=["read_ticket", "delete_ticket", "read_ticket"])
    matches = entry.tool_matcher(selected)
    assert {tool for tool in candidates if matches(tool)} == expected
    assert entry.tools == ["read_ticket", "delete_ticket", "read_ticket"]
    entry.tools.append("added")
    matches = entry.tool_matcher()
    assert {tool for tool in candidates if matches(tool)} == {
        "read_ticket",
        "delete_ticket",
        "added",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 403, 429, 500, 503])
@pytest.mark.parametrize("nested", [False, True])
async def test_upstream_http_failures_are_classified_without_secrets(
    registry, monkeypatch, caplog, status, nested
):
    request = httpx.Request(
        "POST", "https://example.test/private-url-secret", headers={"Authorization": "secret"}
    )
    error = httpx.HTTPStatusError(
        "private-exception-secret",
        request=request,
        response=httpx.Response(status, request=request, text="private-response-secret"),
    )
    if nested:
        error = ExceptionGroup("private-group-secret", [ExceptionGroup("nested", [error])])
    attempts = []

    @asynccontextmanager
    async def denied_transport(*args, **kwargs):
        attempts.append(True)
        raise error
        yield  # pragma: no cover

    monkeypatch.setattr("omnigent.server.mcp_registry.streamable_http_client", denied_transport)
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="private-token-secret"))
    with pytest.raises(McpUpstreamError, match=f"HTTP {status}") as failure:
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="read_ticket")
    assert failure.value.kind == "http"
    assert failure.value.status_code == status
    assert "not retried" in str(failure.value)
    assert len(attempts) == 1
    assert f"http_status={status}" in caplog.text
    assert "service=tracker tool=read_ticket" in caplog.text
    assert "private-" not in caplog.text + str(failure.value)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "kind"),
    [
        (TimeoutError("private-secret"), "timeout"),
        (httpx.ReadTimeout("private-secret"), "timeout"),
        (httpx.ConnectError("private-secret"), "transport"),
        (RuntimeError("private-secret"), "unexpected"),
    ],
)
async def test_non_http_failures_are_safe(registry, monkeypatch, caplog, error, kind):
    @asynccontextmanager
    async def failed_transport(*args, **kwargs):
        raise ExceptionGroup("private-group-secret", [error])
        yield  # pragma: no cover

    monkeypatch.setattr("omnigent.server.mcp_registry.streamable_http_client", failed_transport)
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="private-token-secret"))
    with pytest.raises(McpUpstreamError) as failure:
        await registry.execute("tracker", "alice", SimpleNamespace(), tool="read_ticket")
    assert failure.value.kind == kind
    assert failure.value.status_code is None
    assert "private-" not in caplog.text + str(failure.value)


def _use_upstream(monkeypatch, upstream) -> None:
    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(upstream), **kwargs),
    )


def _rpc_error_upstream(code: int, message: str):
    """An MCP upstream that answers ``initialize`` with a JSON-RPC error."""

    def upstream(request):
        if request.method != "POST":
            return httpx.Response(405)
        rpc = json.loads(request.content)
        error = {"code": code, "message": message, "data": None}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": rpc["id"], "error": error})

    return upstream


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("auth", "hint"),
    [
        ("bearer", "Reconnect the account for this service"),
        ("databricks", "Authorize this connection with the service (sign in to Databricks"),
        ("none", "Ask the server operator"),
    ],
)
async def test_jsonrpc_error_names_the_service_message_and_an_auth_hint(
    db_uri, monkeypatch, caplog, auth, hint
):
    registry = McpRegistry(
        McpRegistryConfig(services=[service(auth=auth)]), CredentialStore(db_uri, _FakeCipher())
    )
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="private-token-secret"))
    message = (
        "BAD_REQUEST: The OAuth token exchange failed with HTTP status code 400 Bad Request. "
        "The returned server response is: Map(error -> invalid_grant)"
    )
    _use_upstream(monkeypatch, _rpc_error_upstream(-32603, message))
    with pytest.raises(McpUpstreamError) as failure:
        await registry.execute("tracker", "alice", SimpleNamespace())
    assert failure.value.kind == "rpc"
    assert failure.value.rpc_code == -32603
    assert str(failure.value).startswith(
        f"MCP service returned an error (JSON-RPC -32603): {message}. {hint}"
    )
    assert "failure=rpc http_status=None rpc_code=-32603" in caplog.text
    assert "invalid_grant" not in caplog.text
    assert "private-" not in caplog.text + str(failure.value)


@pytest.mark.asyncio
async def test_jsonrpc_error_message_is_trimmed_and_credential_values_are_removed(
    registry, monkeypatch
):
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="short-private"))
    message = (
        "Method not found\nwith Bearer private-1 access_token=private-2 "
        '"refresh_token": "private-3" eyJprivate.eyJ4.sig code=private-4&x '
        + "A" * 48
        + " tail 'short-private' "
        + "word " * 100
    )
    _use_upstream(monkeypatch, _rpc_error_upstream(-32601, message))
    with pytest.raises(McpUpstreamError) as failure:
        await registry.execute("tracker", "alice", SimpleNamespace())
    detail = str(failure.value)
    assert detail.startswith(
        "MCP service returned an error (JSON-RPC -32601): Method not found with Bearer "
        '[redacted] access_token=[redacted] "refresh_token": "[redacted]" [redacted] '
        "code=[redacted]&x [redacted] tail '[redacted]' word"
    )
    assert "private" not in detail
    assert "A" * 40 not in detail
    assert "…" in detail and len(detail) < 400
    assert "Reconnect" not in detail


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "status"),
    [
        (McpUpstreamError("MCP service denied access (HTTP 403).", kind="http"), 502),
        (McpUpstreamError("MCP connection test did not finish.", kind="timeout"), 504),
    ],
)
async def test_connection_test_preserves_safe_upstream_diagnosis(
    registry, monkeypatch, failure, status
):
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    monkeypatch.setattr(registry, "probe", AsyncMock(side_effect=failure))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as client:
        response = await client.post("/v1/mcp-registry/services/tracker/test")
    assert response.status_code == status
    assert response.json()["detail"] == str(failure)


def _discovery_upstream(*hang: str, closes: list[httpx.Request] | None = None):
    """An MCP upstream that lists ``read_ticket`` and never answers *hang* requests."""

    async def upstream(request):
        if request.method == "GET":
            return httpx.Response(405)
        if request.method == "DELETE" and closes is not None:
            closes.append(request)
        message = json.loads(request.content) if request.content else {}
        if {request.method, message.get("method")} & set(hang):
            await asyncio.Event().wait()
        if request.method == "DELETE" or "id" not in message:
            return httpx.Response(202)
        result = (
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "probe-test", "version": "1"},
            }
            if message["method"] == "initialize"
            else {"tools": [{"name": "read_ticket", "inputSchema": {"type": "object"}}]}
        )
        return httpx.Response(
            200,
            json={"jsonrpc": "2.0", "id": message["id"], "result": result},
            headers={"mcp-session-id": "probe-session"},
        )

    return upstream


def _use_upstream(monkeypatch, upstream) -> None:
    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_type(transport=httpx.MockTransport(upstream), **kwargs),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("slow", ["credential", "tools/list", "tools/list+DELETE"])
async def test_connection_test_budget_covers_credential_lookup_and_discovery(
    registry, monkeypatch, slow
):
    from omnigent.server import mcp_registry

    monkeypatch.setattr(mcp_registry, "PROBE_TIMEOUT_S", 0.2)
    release = asyncio.Event()
    lookups = []

    async def token(*args):
        lookups.append(asyncio.current_task())
        if slow == "credential":
            await release.wait()
        return "private-test-token"

    monkeypatch.setattr(registry, "token", token)
    _use_upstream(monkeypatch, _discovery_upstream(*slow.split("+")))
    with pytest.raises(McpUpstreamError, match=r"did not finish within 0\.2 seconds") as failure:
        await asyncio.wait_for(registry.probe("tracker", "alice", SimpleNamespace()), budget(5))
    assert failure.value.kind == "timeout"
    assert "private-test-token" not in str(failure.value)
    # A slow refresh keeps running so a rotated refresh token is still saved.
    assert not lookups[0].cancelled()
    release.set()
    assert await lookups[0] == "private-test-token"
    await asyncio.sleep(0)
    assert not registry._token_lookups


@pytest.mark.asyncio
@pytest.mark.parametrize("accepted", ["initialize", "tools/list"])
async def test_request_accepted_without_an_answer_fails_without_waiting(
    registry, monkeypatch, caplog, accepted
):
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="private-test-token"))
    answer = _discovery_upstream()

    async def upstream(request):
        if request.content and json.loads(request.content).get("method") == accepted:
            return httpx.Response(202)
        return await answer(request)

    _use_upstream(monkeypatch, upstream)
    with pytest.raises(McpUpstreamError) as failure:
        await asyncio.wait_for(registry.probe("tracker", "alice", SimpleNamespace()), budget(5))
    assert failure.value.kind == "unanswered"
    assert f"accepted the {accepted} request (HTTP 202) but never answered" in str(failure.value)
    assert "failure=unanswered" in caplog.text


@pytest.mark.asyncio
async def test_connection_test_keeps_discovered_tools_when_session_close_hangs(
    registry, monkeypatch
):
    from omnigent.server import mcp_registry

    monkeypatch.setattr(mcp_registry, "PROBE_CLOSE_TIMEOUT_S", 0.1)
    monkeypatch.setattr(registry, "token", AsyncMock(return_value="private-test-token"))
    closes: list[httpx.Request] = []
    _use_upstream(monkeypatch, _discovery_upstream("DELETE", closes=closes))
    tools = await asyncio.wait_for(
        registry.probe("tracker", "alice", SimpleNamespace()), budget(5)
    )
    assert [tool.name for tool in tools] == ["read_ticket"]
    assert [close.headers["mcp-session-id"] for close in closes] == ["probe-session"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("token", "envelope_writes"), [("é" * 1000, True), ("a" * 4080, False)])
async def test_kms_oversized_serialized_bearer_follows_envelope_gate(
    db_uri, token, envelope_writes
):
    import os
    from unittest.mock import Mock

    from omnigent.stores.credential_store.secret_cipher import KmsSecretCipher

    data_key = os.urandom(32)
    kms = Mock()
    kms.generate_data_key.return_value = {"Plaintext": data_key, "CiphertextBlob": b"dk"}
    kms.decrypt.return_value = {"Plaintext": data_key}
    cipher = KmsSecretCipher(
        "test-key", client=kms, envelope_writes_enabled=lambda: envelope_writes
    )
    store = CredentialStore(db_uri, cipher)
    registry = McpRegistry(McpRegistryConfig(services=[service()]), store)
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.put(
            "/v1/mcp-registry/services/tracker/connection",
            headers={"x-test-user": "alice"},
            json={"token": token},
        )
    assert token not in response.text
    kms.encrypt.assert_not_called()
    if not envelope_writes:
        # Gate off (the default): refused before any KMS request, as before envelopes.
        assert response.status_code == 400, response.text
        assert "4096 serialized bytes" in response.text and "Vault" in response.text
        kms.generate_data_key.assert_not_called()
        assert store.get("alice", "mcp:tracker") is None
        return
    # Over the 4096-byte direct limit: stored via a KMS data key, not refused.
    assert response.status_code == 200, response.text
    kms.generate_data_key.assert_called_once()
    assert kms.generate_data_key.call_args.kwargs["EncryptionContext"]["user_id"] == "alice"
    saved = store.get("alice", "mcp:tracker", with_secret=True)
    assert saved is not None and saved.secret["access_token"] == token


@pytest.mark.asyncio
async def test_bearer_rejects_oversized_ciphertext_after_expansion(registry, monkeypatch):
    monkeypatch.setattr(registry.store._engine.dialect, "name", "mysql")
    token = "é" * 9000
    assert len(json.dumps({"access_token": token}).encode("utf-8")) < 65_535
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.put(
            "/v1/mcp-registry/services/tracker/connection",
            headers={"x-test-user": "alice"},
            json={"token": token},
        )
    assert response.status_code == 400, response.text
    assert "65535 bytes" in response.json()["detail"]
    assert "smaller credential" in response.json()["detail"]
    assert token not in response.text
    assert registry.store.get("alice", "mcp:tracker") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("envelope_writes", "size", "error"),
    [(False, 5200, "4096 serialized bytes"), (True, 5200, None), (True, 60000, "65535 bytes")],
)
async def test_oauth_kms_grant_size(db_uri, monkeypatch, envelope_writes, size, error):
    from unittest.mock import Mock

    from omnigent.server.mcp_registry import McpOAuthHooks
    from omnigent.stores.credential_store.secret_cipher import KmsSecretCipher

    kms = Mock()
    kms.encrypt.return_value = {"CiphertextBlob": b"test-cipher"}
    kms.decrypt.return_value = {"Plaintext": b'{"nonce": "nonce", "verifier": "verifier"}'}
    kms.generate_data_key.return_value = {"Plaintext": b"k" * 32, "CiphertextBlob": b"dk"}
    cipher = KmsSecretCipher(
        "test-key", client=kms, envelope_writes_enabled=lambda: envelope_writes
    )
    store = CredentialStore(db_uri, cipher)
    store.upsert(
        "alice",
        "mcp-pending:tracker",
        secret={"nonce": "nonce", "verifier": "verifier"},
        metadata={},
    )
    kms.encrypt.reset_mock()
    monkeypatch.setattr(store._engine.dialect, "name", "mysql")
    entry = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )
    monkeypatch.setenv("OMNIGENT_MCP_OAUTH_STATE_SECRET", "test-signing-key-32-characters-long")
    registry = McpRegistry(
        McpRegistryConfig(public_url="http://localhost", services=[entry]), store
    )
    tokens = {"access_token": "short", "refresh_token": "x" * size}
    monkeypatch.setattr(registry, "exchange", AsyncMock(return_value=tokens))
    hooks = McpOAuthHooks(registry, entry)
    claims = {"nonce": "nonce", "service": "tracker"}
    if error:
        with pytest.raises(ConnectionError, match=error):
            await hooks.complete("alice", "code", claims)
        assert store.get("alice", "mcp:tracker") is None
    else:
        await hooks.complete("alice", "code", claims)
        kms.decrypt.return_value = {"Plaintext": b"k" * 32}
        saved = store.get("alice", "mcp:tracker", with_secret=True)
        assert saved is not None and saved.secret == tokens
    kms.encrypt.assert_not_called()
    assert kms.generate_data_key.call_count == int(envelope_writes)


@pytest.mark.asyncio
async def test_oversized_refresh_preserves_current_grant(oauth_app, monkeypatch):
    registry = oauth_app.state.mcp_registry
    registry.store.upsert(
        "alice",
        "mcp:tracker",
        secret={"access_token": "old", "refresh_token": "refresh"},
        metadata={"expires_at": 0},
    )
    before = registry.store.get("alice", "mcp:tracker", with_secret=True)
    monkeypatch.setattr(registry.store._engine.dialect, "name", "mysql")
    monkeypatch.setattr(
        registry,
        "exchange",
        AsyncMock(return_value={"access_token": "short", "refresh_token": "é" * 9000}),
    )
    with pytest.raises(ConnectionError, match="65535 bytes"):
        await registry.token(registry.services["tracker"], "alice", oauth_app.state)
    assert registry.store.get("alice", "mcp:tracker", with_secret=True) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["bearer", "start", "callback", "refresh"])
async def test_backend_value_errors_do_not_expose_details(oauth_app, monkeypatch, caplog, phase):
    registry = oauth_app.state.mcp_registry
    if phase == "bearer":
        registry.services["tracker"] = service()
    if phase == "refresh":
        registry.store.upsert(
            "alice",
            "mcp:tracker",
            secret={"access_token": "expired", "refresh_token": "refresh"},
            metadata={"expires_at": 0},
        )
    monkeypatch.setattr(
        registry, "exchange", AsyncMock(return_value={"access_token": "synthetic-token"})
    )
    marker = "synthetic-private-backend-detail"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=oauth_app, raise_app_exceptions=False),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        if phase == "callback":
            start = await browser.get("/v1/connections/mcp-tracker/connect")
            assert start.status_code == 302
            state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
        monkeypatch.setattr(
            registry.store._cipher, "encrypt", Mock(side_effect=ValueError(marker))
        )
        if phase == "bearer":
            response = await browser.put(
                "/v1/mcp-registry/services/tracker/connection", json={"token": "synthetic-token"}
            )
        elif phase == "start":
            response = await browser.get("/v1/connections/mcp-tracker/connect")
        elif phase == "callback":
            response = await browser.get(
                "/v1/connections/mcp-tracker/callback",
                params={"code": "synthetic-code", "state": state},
            )
        else:
            response = await browser.post("/v1/mcp-registry/services/tracker/test")
    assert response.status_code == (502 if phase == "refresh" else 500)
    assert marker not in response.text + caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["disallowed", "ciphertext-size"])
async def test_oauth_start_errors_redirect_without_pending_grant(oauth_app, monkeypatch, failure):
    registry = oauth_app.state.mcp_registry
    if failure == "disallowed":
        registry.services["tracker"].allowed_users = ["bob"]
    else:
        monkeypatch.setattr(registry.store._engine.dialect, "name", "mysql")
        monkeypatch.setattr(registry.store._cipher, "encrypt", Mock(return_value="x" * 65_536))
    upsert = Mock(wraps=registry.store.upsert)
    monkeypatch.setattr(registry.store, "upsert", upsert)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=oauth_app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        response = await browser.get("/v1/connections/mcp-tracker/connect?return_to=/settings/mcp")
    assert response.status_code == 302
    assert response.headers["location"] == "/settings/mcp?mcp-tracker=error"
    assert upsert.call_count == (0 if failure == "disallowed" else 1)
    assert registry.store.get("alice", "mcp-pending:tracker") is None


@pytest.mark.asyncio
async def test_oauth_connect_keeps_event_loop_responsive(oauth_app, monkeypatch):
    entered, release = asyncio.Event(), threading.Event()
    loop = asyncio.get_running_loop()

    def blocked_upsert(*args, **kwargs):
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(budget(5)), "OAuth begin blocked the event loop"

    monkeypatch.setattr(oauth_app.state.mcp_registry.store, "upsert", blocked_upsert)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=oauth_app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        pending = asyncio.create_task(browser.get("/v1/connections/mcp-tracker/connect"))
        try:
            await asyncio.wait_for(entered.wait(), timeout=budget(5))
            catalog = await asyncio.wait_for(
                browser.get("/v1/mcp-registry/services"), timeout=budget(1)
            )
            assert catalog.status_code == 200
            assert not pending.done()
        finally:
            release.set()
            response = await asyncio.wait_for(pending, timeout=budget(5))
    assert response.status_code == 302
    assert response.headers["location"].startswith("https://auth.example.test/authorize?")


@pytest.mark.asyncio
async def test_oauth_rejects_superseded_nonce_and_completed_callback(oauth_app, monkeypatch):
    registry = oauth_app.state.mcp_registry
    exchange = AsyncMock(return_value={"access_token": "synthetic-token", "expires_in": 3600})
    monkeypatch.setattr(registry, "exchange", exchange)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=oauth_app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        states = []
        for _ in range(2):
            start = await browser.get(
                "/v1/connections/mcp-tracker/connect?return_to=/settings/mcp"
            )
            assert start.status_code == 302
            states.append(parse_qs(urlsplit(start.headers["location"]).query)["state"][0])
        stale = await browser.get(
            "/v1/connections/mcp-tracker/callback",
            params={"code": "synthetic-code", "state": states[0]},
        )
        assert stale.status_code == 302
        assert stale.headers["location"] == "/settings/mcp?mcp-tracker=error"
        exchange.assert_not_awaited()
        assert registry.store.get("alice", "mcp:tracker") is None
        assert registry.store.get("alice", "mcp-pending:tracker") is not None

        for status in ("connected", "error"):
            callback = await browser.get(
                "/v1/connections/mcp-tracker/callback",
                params={"code": "synthetic-code", "state": states[1]},
            )
            assert callback.status_code == 302
            assert callback.headers["location"] == f"/settings/mcp?mcp-tracker={status}"
            exchange.assert_awaited_once()
            assert registry.store.get("alice", "mcp-pending:tracker") is None
            assert registry.store.get("alice", "mcp:tracker", with_secret=True).secret == {
                "access_token": "synthetic-token",
                "expires_in": 3600,
            }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", ["timeout", "non-json", "array", "expiry", "infinite", "token-type", "empty-token"]
)
async def test_oauth_callback_errors_redirect_without_provider_secrets(
    oauth_app, monkeypatch, caplog, failure
):
    store = oauth_app.state.mcp_registry.store
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=oauth_app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        start = await browser.get("/v1/connections/mcp-tracker/connect?return_to=/settings/mcp")
        assert start.status_code == 302
        state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
        marker = "private-provider-response-do-not-log"

        def exchange(request):
            if failure == "timeout":
                raise httpx.ReadTimeout(marker, request=request)
            if failure == "non-json":
                return httpx.Response(200, text=marker)
            if failure == "array":
                return httpx.Response(200, json=[marker])
            response = {"access_token": marker, "token_type": "Bearer", "expires_in": 3600}
            if failure == "expiry":
                response["expires_in"] = marker
            if failure == "infinite":
                response["expires_in"] = "Infinity"
            if failure == "token-type":
                response["token_type"] = 123
            if failure == "empty-token":
                response["access_token"] = ""
            return httpx.Response(200, json=response)

        client_type = httpx.AsyncClient
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            lambda **kwargs: client_type(transport=httpx.MockTransport(exchange), **kwargs),
        )
        callback = await browser.get(
            "/v1/connections/mcp-tracker/callback",
            params={"code": "synthetic-code", "state": state},
        )
        assert callback.status_code == 302
        assert callback.headers["location"] == "/settings/mcp?mcp-tracker=error"
        assert marker not in caplog.text + callback.text + callback.headers["location"]
        assert store.get("alice", "mcp:tracker") is None
        assert store.get("alice", "mcp-pending:tracker") is None


@pytest.mark.asyncio
async def test_catalog_cursor_bounds_credential_reads_and_filters_services(db_uri, monkeypatch):
    from unittest.mock import Mock

    entries = [service(id=f"service-{i:03}") for i in range(105)]
    entries.append(service(id="private-service", allowed_users=["bob"]))
    registry = McpRegistry(
        McpRegistryConfig(services=list(reversed(entries))), CredentialStore(db_uri, _FakeCipher())
    )
    lookup = Mock(return_value=None)
    monkeypatch.setattr(registry.store, "get", lookup)
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as browser:
        seen = []
        cursor = ""
        for size in (50, 50, 5):
            lookup.reset_mock()
            response = await browser.get("/v1/mcp-registry/services", params={"after": cursor})
            assert response.status_code == 200
            assert "private-service" not in response.text
            assert response.headers["cache-control"] == "no-store"
            data = response.json()
            assert len(data["data"]) == lookup.call_count == size
            seen.extend(s["id"] for s in data["data"])
            cursor = data["next_cursor"]
        assert cursor is None
        assert seen == [f"service-{i:03}" for i in range(105)]
        for limit in (0, 101):
            lookup.reset_mock()
            response = await browser.get("/v1/mcp-registry/services", params={"limit": limit})
            assert response.status_code == 422
            lookup.assert_not_called()
        # A removed continuation key still resumes lexicographically.
        del registry.services["service-049"]
        response = await browser.get(
            "/v1/mcp-registry/services", params={"after": "service-049", "limit": 1}
        )
        assert response.json()["data"][0]["id"] == "service-050"


@pytest.mark.asyncio
async def test_refresh_locks_release_after_waiters_finish_or_cancel(registry, monkeypatch):
    import gc

    entry = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )
    registry.store.upsert(
        "alice",
        "mcp:tracker",
        secret={"access_token": "expired", "refresh_token": "refresh"},
        metadata={"expires_at": 0},
    )
    started, release = asyncio.Event(), asyncio.Event()

    async def exchange(*args):
        started.set()
        await release.wait()
        return {"access_token": "fresh", "expires_in": 3600}

    refresh = AsyncMock(side_effect=exchange)
    monkeypatch.setattr(registry, "exchange", refresh)
    leader = asyncio.create_task(registry.token(entry, "alice", SimpleNamespace()))
    await started.wait()
    cancelled = asyncio.create_task(registry.token(entry, "alice", SimpleNamespace()))
    waiter = asyncio.create_task(registry.token(entry, "alice", SimpleNamespace()))
    await asyncio.sleep(0)
    cancelled.cancel()
    with pytest.raises(asyncio.CancelledError):
        await cancelled
    assert len(registry._locks) == 1
    release.set()
    assert await asyncio.gather(leader, waiter) == ["fresh", "fresh"]
    refresh.assert_awaited_once()
    del leader, waiter, cancelled
    await asyncio.sleep(0)
    gc.collect()
    assert not registry._locks


async def test_tls_context_reuses_the_bundle_and_rereads_an_operator_ca(monkeypatch):
    from omnigent.server import mcp_registry

    built: list[object] = []

    def build(**_kwargs):
        built.append(object())
        return built[-1]

    monkeypatch.setattr(mcp_registry.httpx, "create_ssl_context", build)
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.delenv("SSL_CERT_DIR", raising=False)
    mcp_registry._bundled_tls_context.cache_clear()
    try:
        assert await mcp_registry._tls_context() is await mcp_registry._tls_context()
        assert len(built) == 1
        monkeypatch.setenv("SSL_CERT_DIR", "/opt/work/operator-ca")
        first, second = await mcp_registry._tls_context(), await mcp_registry._tls_context()
        assert first is not second
        assert len(built) == 3
    finally:
        mcp_registry._bundled_tls_context.cache_clear()


def _databricks_state(registry, *, expires_at, client=None):
    from omnigent.connections.databricks import DatabricksConnectionStore
    from omnigent.server.databricks_app import DatabricksTokenSet

    store = DatabricksConnectionStore(registry.store.storage_location, _FakeCipher())
    if expires_at is not None:
        store.upsert(
            "alice",
            workspace_host="https://workspace.example.test",
            databricks_user="alice@example.test",
            databricks_user_id="1",
            tokens=DatabricksTokenSet("dbx-token", "dbx-refresh", expires_at, None, "all-apis"),
        )
    return SimpleNamespace(databricks_store=store, databricks_client=client)


@pytest.mark.asyncio
async def test_account_status_comes_from_the_stored_account_not_the_configuration(
    registry, monkeypatch
):
    from omnigent.server.databricks_app import DatabricksAppError

    status = registry.account_status
    assert await status(service(auth="none"), "alice", SimpleNamespace()) == (
        "not_needed",
        None,
        None,
    )
    bearer = service()
    assert (await status(bearer, "alice", SimpleNamespace()))[0] == "sign_in_required"
    registry.store.upsert("alice", "mcp:tracker", secret={"access_token": "t"}, metadata={})
    assert (await status(bearer, "alice", SimpleNamespace()))[0] == "connected"

    databricks = service(auth="databricks")
    unavailable = await status(databricks, "alice", SimpleNamespace(databricks_store=None))
    assert unavailable == ("unavailable", "Databricks sign-in is not set up on this server.", None)
    missing = _databricks_state(registry, expires_at=None)
    assert await status(databricks, "alice", missing) == ("sign_in_required", None, None)
    valid = _databricks_state(registry, expires_at=int(time.time()) + 3600)
    assert await status(databricks, "alice", valid) == (
        "connected",
        None,
        "https://workspace.example.test",
    )
    # An expired token is refreshed as a call would; a refused refresh needs a new sign-in.
    client = SimpleNamespace(refresh_token=AsyncMock(side_effect=DatabricksAppError("expired")))
    lapsed = _databricks_state(registry, expires_at=1, client=client)
    state, detail, workspace = await status(databricks, "alice", lapsed)
    assert (state, workspace) == ("sign_in_required", "https://workspace.example.test")
    assert "expired or was revoked" in detail
    client.refresh_token.assert_awaited_once()

    oauth = service(
        auth="oauth",
        oauth={
            "authorize_url": "https://auth.example.test/authorize",
            "token_url": "https://auth.example.test/token",
            "client_id": "demo",
        },
    )
    registry.store.upsert(
        "alice",
        "mcp:tracker",
        secret={"access_token": "old", "refresh_token": "refresh"},
        metadata={"expires_at": 0},
    )
    monkeypatch.setattr(
        registry, "exchange", AsyncMock(side_effect=ConnectionError("provider unreachable"))
    )
    assert (await status(oauth, "alice", SimpleNamespace()))[0] == "error"
    monkeypatch.setattr(
        registry, "exchange", AsyncMock(side_effect=McpSignInRequired("reconnect the account"))
    )
    assert await status(oauth, "alice", SimpleNamespace()) == (
        "sign_in_required",
        "reconnect the account",
        None,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "status_code", "sign_in"),
    [
        (McpSignInRequired("Connect this MCP account in Settings > MCP"), 400, True),
        (McpUpstreamError("Rejected (HTTP 401).", kind="http", status_code=401), 502, True),
        (McpUpstreamError("Denied (HTTP 403).", kind="http", status_code=403), 502, False),
        (ConnectionError("provider unreachable"), 400, False),
    ],
)
async def test_failed_connection_test_says_when_signing_in_fixes_it(
    registry, monkeypatch, failure, status_code, sign_in
):
    app = FastAPI()
    app.include_router(create_mcp_registry_router(registry, TestIdentity()), prefix="/v1")
    monkeypatch.setattr(registry, "probe", AsyncMock(side_effect=failure))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"x-test-user": "alice"},
    ) as client:
        response = await client.post("/v1/mcp-registry/services/tracker/test")
        catalog = (await client.get("/v1/mcp-registry/services")).json()["data"][0]
    assert response.status_code == status_code
    assert response.json().get("sign_in_required", False) is sign_in
    assert str(failure).split(" The operation")[0] in response.json()["detail"]
    assert {k: catalog[k] for k in ("connected", "status", "status_detail", "workspace_host")} == {
        "connected": False,
        "status": "sign_in_required",
        "status_detail": None,
        "workspace_host": None,
    }

"""Server wiring for Databricks Sandboxes that run as their owner.

``create_app`` turns the Databricks account connection store into a blocking per-user
resolver on the sandbox deployment, so an owner-identity launcher acts with
the session owner's own (server-refreshed) token.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI

from omnigent.connections.databricks import DatabricksConnectionStore
from omnigent.db.utils import now_epoch
from omnigent.onboarding.sandboxes.databricks_sandbox import DatabricksSandboxLauncher
from omnigent.onboarding.sandboxes.profiles import ProviderSandboxProfile
from omnigent.runtime.agent_cache import AgentCache
from omnigent.server.app import create_app
from omnigent.server.connections_registry import blocking_owner_resolver, connection_providers
from omnigent.server.databricks_app import (
    DatabricksAppError,
    DatabricksConfig,
    DatabricksTokenRejected,
    DatabricksTokenSet,
)
from omnigent.server.databricks_identity import DatabricksReconnectRequired
from omnigent.server.feature_flags import resolve_feature_flags
from omnigent.server.managed_hosts import build_owner_launcher, parse_sandbox_config
from omnigent.stores.agent_store.sqlalchemy_store import SqlAlchemyAgentStore
from omnigent.stores.artifact_store.local import LocalArtifactStore
from omnigent.stores.comment_store.sqlalchemy_store import SqlAlchemyCommentStore
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.file_store.sqlalchemy_store import SqlAlchemyFileStore
from omnigent.stores.host_store import HostStore

_WS = "https://ws.cloud.databricks.com"


class _MemoryCipher:
    def __init__(self) -> None:
        self.values: dict[str, tuple[str, dict[str, str]]] = {}

    def encrypt(self, plaintext: str, *, context: Mapping[str, str]) -> str:
        ciphertext = uuid.uuid4().hex
        self.values[ciphertext] = (plaintext, dict(context))
        return ciphertext

    def decrypt(self, ciphertext: str, *, context: Mapping[str, str]) -> str | None:
        plaintext, expected = self.values[ciphertext]
        return plaintext if expected == dict(context) else None


def _connect(store: DatabricksConnectionStore, user: str, token: str, *, ttl_s: int) -> None:
    store.upsert(
        user,
        workspace_host=_WS,
        databricks_user=user,
        databricks_user_id="1",
        tokens=DatabricksTokenSet(token, f"refresh-{user}", now_epoch() + ttl_s, None, "all-apis"),
    )


def _databricks_provider():
    (provider,) = [p for p in connection_providers() if p.name == "databricks"]
    return provider


async def test_owner_resolver_refreshes_a_token_that_would_lapse_before_the_next_keepalive(
    db_uri: str,
) -> None:
    store = DatabricksConnectionStore(db_uri, _MemoryCipher())
    # 10 minutes left: fine for the broker's 5-minute margin, too short for a
    # proxy bearer that the keepalive only rewrites every ~10 minutes.
    _connect(store, "alice", "stale", ttl_s=600)
    client = SimpleNamespace(
        refresh_token=AsyncMock(
            return_value=DatabricksTokenSet("fresh", "r2", now_epoch() + 3600, None, "all-apis")
        )
    )
    provider = _databricks_provider()
    assert provider.owner_identity_resolver is not None
    assert provider.credential_resolver is not None
    resolve = blocking_owner_resolver(provider.owner_identity_resolver, store=store, client=client)

    payload = await asyncio.to_thread(resolve, "alice")

    assert payload == {"token": "fresh", "workspace_host": _WS}
    client.refresh_token.assert_awaited_once_with(_WS, "refresh-alice")
    # The broker path keeps its own, shorter margin: 10 minutes left is no refresh.
    _connect(store, "bob", "bob-current", ttl_s=600)
    client.refresh_token.reset_mock()
    broker = await provider.credential_resolver("bob", store=store, client=client)
    assert broker == {"token": "bob-current", "workspace_host": _WS}
    client.refresh_token.assert_not_awaited()
    assert await asyncio.to_thread(resolve, "carol") is None


async def test_a_rejected_refresh_asks_the_owner_to_reconnect(db_uri: str) -> None:
    store = DatabricksConnectionStore(db_uri, _MemoryCipher())
    _connect(store, "frank", "stale", ttl_s=60)
    client = SimpleNamespace(
        refresh_token=AsyncMock(
            side_effect=DatabricksTokenRejected("Databricks token endpoint returned 400")
        )
    )
    provider = _databricks_provider()
    assert provider.owner_identity_resolver is not None
    resolve = blocking_owner_resolver(provider.owner_identity_resolver, store=store, client=client)
    launcher = DatabricksSandboxLauncher(workspace_host=_WS)
    launcher.bind_owner_credential(lambda: resolve("frank"))

    # Concurrent launches share the one rejected refresh, and none says "Connect first".
    results = await asyncio.gather(
        *(asyncio.to_thread(launcher._resolve_owner) for _ in range(4)), return_exceptions=True
    )

    assert all(isinstance(result, DatabricksReconnectRequired) for result in results)
    assert all("Reconnect Databricks" in str(result) for result in results)
    assert not any("Connect Databricks first" in str(result) for result in results)
    client.refresh_token.assert_awaited_once_with(_WS, "refresh-frank")
    # The broker keeps answering "no credential" rather than raising.
    assert provider.credential_resolver is not None
    assert await provider.credential_resolver("frank", store=store, client=client) is None


@pytest.mark.parametrize(("ttl_s", "expected"), [(60, "current"), (-60, None)])
async def test_a_failed_refresh_that_is_not_a_rejection_keeps_a_still_valid_token(
    db_uri: str, ttl_s: int, expected: str | None
) -> None:
    # A token endpoint outage must not read as "reconnect Databricks" while the
    # current token still works; an expired one has nothing to fall back on.
    store = DatabricksConnectionStore(db_uri, _MemoryCipher())
    _connect(store, "dave", "current", ttl_s=ttl_s)
    client = SimpleNamespace(
        refresh_token=AsyncMock(side_effect=DatabricksAppError("returned 503"))
    )
    provider = _databricks_provider()
    assert provider.owner_identity_resolver is not None
    resolve = blocking_owner_resolver(provider.owner_identity_resolver, store=store, client=client)

    payload = await asyncio.to_thread(resolve, "dave")

    client.refresh_token.assert_awaited_once_with(_WS, "refresh-dave")
    assert payload == ({"token": expected, "workspace_host": _WS} if expected else None)


async def test_concurrent_requests_share_one_refresh(db_uri: str) -> None:
    store = DatabricksConnectionStore(db_uri, _MemoryCipher())
    _connect(store, "erin", "stale", ttl_s=60)

    async def refresh(_host: str, _refresh_token: str) -> DatabricksTokenSet:
        await asyncio.sleep(0.2)
        return DatabricksTokenSet("fresh", "r2", now_epoch() + 3600, None, "all-apis")

    client = SimpleNamespace(refresh_token=AsyncMock(side_effect=refresh))
    provider = _databricks_provider()
    assert provider.owner_identity_resolver is not None
    resolve = blocking_owner_resolver(provider.owner_identity_resolver, store=store, client=client)

    payloads = await asyncio.gather(*(asyncio.to_thread(resolve, "erin") for _ in range(4)))

    assert payloads == [{"token": "fresh", "workspace_host": _WS}] * 4
    client.refresh_token.assert_awaited_once()


def _app(db_uri: str, tmp_path: Path, *, manages_profiles: bool = False, **kwargs: Any) -> FastAPI:
    artifact_store = LocalArtifactStore(str(tmp_path / "artifacts"))
    sandbox = parse_sandbox_config(
        {
            "provider": "databricks",
            "server_url": "https://srv.example",
            "databricks": {"workspace_host": _WS},
        }
    )
    assert sandbox is not None
    sandbox = replace(
        sandbox, configs=(replace(sandbox.default, manages_profiles=manages_profiles),)
    )
    return create_app(
        agent_store=SqlAlchemyAgentStore(db_uri),
        file_store=SqlAlchemyFileStore(db_uri),
        conversation_store=SqlAlchemyConversationStore(db_uri),
        artifact_store=artifact_store,
        agent_cache=AgentCache(artifact_store=artifact_store, cache_dir=tmp_path / "cache"),
        comment_store=SqlAlchemyCommentStore(db_uri),
        host_store=HostStore(db_uri),
        sandbox_config=sandbox,
        **kwargs,
    )


@pytest.mark.parametrize("profiles_enabled", [False, True])
async def test_create_app_binds_owner_launchers_to_databricks_connect(
    runtime_init: None, db_uri: str, tmp_path: Path, monkeypatch, profiles_enabled
) -> None:
    profile = ProviderSandboxProfile(id="build", name="Build", revision="r1")
    seen = []

    def list_profiles(self, context):
        seen.append((context.user_id, self._resolve_owner()))
        return [profile]

    def select_profile(self, context, selected):
        assert selected == profile
        seen.append((context.user_id, self._resolve_owner()))

    if profiles_enabled:
        monkeypatch.setattr(DatabricksSandboxLauncher, "manages_profiles", True)
        monkeypatch.setattr(DatabricksSandboxLauncher, "list_profiles", list_profiles)
        monkeypatch.setattr(DatabricksSandboxLauncher, "select_profile", select_profile)
    store = DatabricksConnectionStore(db_uri, _MemoryCipher())
    _connect(store, "alice@example.com", "alice-token", ttl_s=3600)
    app = _app(
        db_uri,
        tmp_path,
        manages_profiles=profiles_enabled,
        databricks_config=DatabricksConfig(
            client_id="cid", client_secret="secret", redirect_uri=f"{_WS}/cb", scopes="all-apis"
        ),
        databricks_store=store,
        feature_flags=resolve_feature_flags(
            {"OMNIGENT_FEATURES": "sandbox_profiles" if profiles_enabled else "-sandbox_profiles"}
        ),
    )
    deployment = app.state.sandbox_config

    assert set(deployment.owner_credentials) == {"databricks"}
    launcher = build_owner_launcher(deployment.default, deployment, "alice@example.com")
    assert isinstance(launcher, DatabricksSandboxLauncher)
    token, host = await asyncio.to_thread(launcher._resolve_owner)
    assert (token, host) == ("alice-token", _WS)
    if profiles_enabled:
        saved = await asyncio.to_thread(
            app.state.sandbox_profiles.resolve, "build", user_id="alice@example.com"
        )
        assert saved["id"] == profile.id
        assert saved["user_id"] == "alice@example.com"
        assert len(seen) == 2
        assert all(row == ("alice@example.com", ("alice-token", _WS)) for row in seen)
    else:
        assert app.state.sandbox_profiles is None


async def test_create_app_without_databricks_connect_binds_nothing(
    runtime_init: None, db_uri: str, tmp_path: Path
) -> None:
    app = _app(db_uri, tmp_path)

    assert dict(app.state.sandbox_config.owner_credentials) == {}


async def test_owner_resolver_keeps_the_callers_workspace_scope() -> None:
    from omnigent.db.db_models import current_workspace_id, workspace_scope

    seen: list[int] = []

    async def resolver(user_id: str, *, store: object, client: object) -> dict[str, object]:
        seen.append(current_workspace_id())
        return {"token": user_id, "workspace_host": _WS}

    resolve = blocking_owner_resolver(resolver, store=None, client=None)

    def _in_scope() -> dict[str, object] | None:
        with workspace_scope(7):
            return resolve("alice")

    assert await asyncio.to_thread(_in_scope) == {"token": "alice", "workspace_host": _WS}
    assert seen == [7]

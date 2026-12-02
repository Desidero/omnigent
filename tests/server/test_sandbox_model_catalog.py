"""New Chat model choices from a sandbox provider that lists its owner's models."""

from __future__ import annotations

import asyncio
import logging
import threading
import traceback
from collections.abc import Callable, Mapping
from dataclasses import replace
from typing import Any

import httpx
import pytest

from omnigent.onboarding.sandboxes.base import (
    NoOwnerModels,
    OwnerCredentialMissingError,
    OwnerHarnessCatalogUnavailable,
)
from omnigent.onboarding.sandboxes.databricks_sandbox import DatabricksSandboxLauncher
from omnigent.server.managed_hosts import NoReachableModels, parse_sandbox_config
from omnigent.server.sandbox_model_catalog import (
    OwnerModelCatalog,
    OwnerModelListingFailed,
    bind_owner_model_catalogs,
)
from tests._helpers.polling import poll_until_async

WORKSPACE = "https://workspace.example.com"
ROWS = [{"id": "omnigent/system.ai.claude-opus-5-5", "displayName": "Claude Opus 5.5"}]


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class _ListingLauncher:
    """A launcher that lists through *answer(owner, harness)*."""

    lists_owner_models = True
    owner_credential_provider = "databricks"

    def __init__(self, answer: Callable[[str, str], Any], calls: list[tuple[str, str]]) -> None:
        self._answer = answer
        self._calls = calls
        self._owner = ""

    def bind_owner(self, owner: str) -> None:
        self._owner = owner

    def bind_owner_credential(self, resolve: Callable[[], Mapping[str, object] | None]) -> None:
        assert resolve() == {"token": f"token-{self._owner}"}

    def owner_model_options(self, harness: str) -> Any:
        self._calls.append((self._owner, harness))
        return self._answer(self._owner, harness)


def _catalog(
    answer: Callable[[str, str], Any], **kwargs: Any
) -> tuple[OwnerModelCatalog, list[tuple[str, str]]]:
    calls: list[tuple[str, str]] = []
    catalog = OwnerModelCatalog(
        lambda: _ListingLauncher(answer, calls),
        lambda user: {"token": f"token-{user}"},
        **kwargs,
    )
    return catalog, calls


async def test_listing_is_cached_per_owner_and_harness() -> None:
    clock = _Clock()
    catalog, calls = _catalog(lambda owner, harness: [{"id": f"{owner}/{harness}"}], clock=clock)
    assert await catalog("native-pi", "alice") == [{"id": "alice/pi-native"}]
    assert await catalog("pi-native", "alice") == [{"id": "alice/pi-native"}]
    assert await catalog("pi-native", "bob") == [{"id": "bob/pi-native"}]
    assert await catalog("claude-native", "alice") == [{"id": "alice/claude-native"}]
    assert calls == [("alice", "pi-native"), ("bob", "pi-native"), ("alice", "claude-native")]
    clock.now += 301
    await catalog("pi-native", "alice")
    assert calls[-1] == ("alice", "pi-native") and len(calls) == 4


async def test_concurrent_requests_share_one_listing() -> None:
    release = threading.Event()

    def answer(_owner: str, _harness: str) -> list[dict[str, Any]]:
        release.wait(5)
        return ROWS

    catalog, calls = _catalog(answer)
    pending = [asyncio.ensure_future(catalog("pi-native", "alice")) for _ in range(3)]
    await poll_until_async(lambda: calls, timeout_s=5)
    release.set()
    assert await asyncio.gather(*pending) == [ROWS] * 3
    assert len(calls) == 1


async def test_a_slow_listing_gives_up_in_budget_and_still_fills_the_cache() -> None:
    release = threading.Event()

    def answer(_owner: str, _harness: str) -> list[dict[str, Any]]:
        release.wait(5)
        return ROWS

    catalog, calls = _catalog(answer, budget_s=0.05)
    with pytest.raises(TimeoutError):
        await catalog("pi-native", "alice")
    release.set()
    for _ in range(100):
        if catalog._cache:
            break
        await asyncio.sleep(0.01)
    assert await catalog("pi-native", "alice") == ROWS
    assert len(calls) == 1


async def test_a_stale_listing_answers_when_the_refresh_fails_or_stalls() -> None:
    clock = _Clock()
    outcomes: list[Any] = [ROWS, RuntimeError("workspace unreachable"), "stall"]
    release = threading.Event()

    def answer(_owner: str, _harness: str) -> Any:
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        if outcome == "stall":
            release.wait(5)
            return []
        return outcome

    catalog, _calls = _catalog(answer, clock=clock, budget_s=0.05)
    assert await catalog("pi-native", "alice") == ROWS
    clock.now += 301
    assert await catalog("pi-native", "alice") == ROWS  # refresh failed
    assert await catalog("pi-native", "alice") == ROWS  # refresh stalled
    release.set()


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectError("connect failed: https://workspace.example.com/api/2.0/x"),
        OwnerCredentialMissingError(
            "your Databricks connection is for https://workspace.example.com"
        ),
    ],
)
async def test_a_failed_listing_without_history_raises_without_naming_the_workspace(
    error: Exception, caplog: pytest.LogCaptureFixture
) -> None:
    def answer(_owner: str, _harness: str) -> Any:
        raise error

    catalog, _calls = _catalog(answer)
    caplog.set_level(logging.DEBUG)
    with pytest.raises(OwnerModelListingFailed) as raised:
        await catalog("pi-native", "alice")
    # The route logs this with its traceback; neither may carry the workspace.
    logged = "".join(traceback.format_exception(raised.value)) + caplog.text
    assert type(error).__name__ in logged
    assert "workspace.example.com" not in logged


@pytest.mark.parametrize("refresh", ["fails", "stalls"])
async def test_an_expired_no_models_answer_does_not_outlive_a_failed_refresh(refresh: str) -> None:
    clock = _Clock()
    release = threading.Event()
    answers = iter(["no models", refresh])

    def answer(_owner: str, _harness: str) -> Any:
        outcome = next(answers)
        if outcome == "no models":
            raise NoOwnerModels("This workspace serves no Codex models to your account.")
        if outcome == "fails":
            raise RuntimeError("workspace unreachable")
        release.wait(5)
        return ROWS

    catalog, _calls = _catalog(answer, clock=clock, budget_s=0.05)
    with pytest.raises(NoReachableModels):
        await catalog("codex-native", "alice")
    clock.now += 301
    expected = OwnerModelListingFailed if refresh == "fails" else TimeoutError
    with pytest.raises(expected):
        await catalog("codex-native", "alice")
    release.set()


async def test_a_certain_empty_listing_blocks_and_is_cached() -> None:
    def answer(_owner: str, _harness: str) -> Any:
        raise NoOwnerModels("This workspace serves no Codex models to your account.")

    catalog, calls = _catalog(answer)
    for _ in range(2):
        with pytest.raises(NoReachableModels, match="no Codex models"):
            await catalog("codex-native", "alice")
    assert len(calls) == 1


async def test_a_missing_harness_catalog_is_passed_on_and_cached() -> None:
    def answer(_owner: str, _harness: str) -> Any:
        raise OwnerHarnessCatalogUnavailable(["databricks-gpt-5-6-sol"])

    catalog, calls = _catalog(answer)
    for _ in range(2):
        with pytest.raises(OwnerHarnessCatalogUnavailable) as raised:
            await catalog("codex-native", "alice")
        assert raised.value.served_models == ("databricks-gpt-5-6-sol",)
    assert len(calls) == 1


def test_databricks_launcher_passes_on_a_missing_harness_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from omnigent.models.databricks_harness_catalog import NoHarnessCatalog

    def listing(*_: Any, **__: Any) -> Any:
        raise NoHarnessCatalog(["databricks-gpt-5-6-sol"])

    monkeypatch.setattr(
        "omnigent.models.databricks_harness_catalog.databricks_harness_model_options", listing
    )
    launcher = _launcher({"token": "owner-token", "workspace_host": WORKSPACE})
    with pytest.raises(OwnerHarnessCatalogUnavailable) as raised:
        launcher.owner_model_options("codex-native")
    assert raised.value.served_models == ("databricks-gpt-5-6-sol",)


async def test_an_unlisted_harness_and_an_anonymous_caller_get_none_or_nothing() -> None:
    catalog, calls = _catalog(lambda _owner, _harness: None)
    assert await catalog("cursor-native", "alice") is None
    assert await catalog("cursor-native", None) == []
    assert calls == [("alice", "cursor-native")]


def _databricks_deployment() -> Any:
    return parse_sandbox_config(
        {
            "provider": "databricks",
            "server_url": "https://omnigent.example.com",
            "databricks": {"workspace_host": WORKSPACE},
        }
    )


def test_binding_gives_the_databricks_provider_a_default_catalog() -> None:
    deployment = _databricks_deployment()
    assert "default_models" not in deployment.provider_ui_capabilities()["databricks"]
    # No account connection configured: nothing to list with.
    assert bind_owner_model_catalogs(deployment) is deployment
    connected = bind_owner_model_catalogs(
        replace(deployment, owner_credentials={"databricks": lambda _user: None})
    )
    assert isinstance(connected.default.default_model_options, OwnerModelCatalog)
    assert connected.provider_ui_capabilities()["databricks"]["default_models"] is True


def test_binding_keeps_a_provider_hook_of_its_own() -> None:
    async def own(_harness: str, _user: str | None) -> list[dict[str, Any]]:
        return []

    deployment = _databricks_deployment()
    deployment = replace(
        deployment,
        configs=(replace(deployment.default, default_model_options=own),),
        owner_credentials={"databricks": lambda _user: None},
    )
    assert bind_owner_model_catalogs(deployment).default.default_model_options is own


def _launcher(payload: Mapping[str, object] | None) -> DatabricksSandboxLauncher:
    launcher = DatabricksSandboxLauncher(workspace_host=WORKSPACE)
    launcher.bind_owner_credential(lambda: payload)
    return launcher


def test_databricks_launcher_lists_with_the_owners_token(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[str, str, str]] = []

    def listing(harness: str, host: str, token: str, **_: Any) -> list[dict[str, Any]]:
        seen.append((harness, host, token))
        return ROWS

    monkeypatch.setattr(
        "omnigent.models.databricks_harness_catalog.databricks_harness_model_options", listing
    )
    launcher = _launcher({"token": "owner-token", "workspace_host": WORKSPACE + "/"})
    assert launcher.owner_model_options("pi-native") == ROWS
    assert seen == [("pi-native", WORKSPACE, "owner-token")]


def test_databricks_launcher_lists_nothing_for_an_unlisted_harness() -> None:
    def refuse() -> Mapping[str, object] | None:
        raise AssertionError("no credential is needed for an unlisted harness")

    launcher = DatabricksSandboxLauncher(workspace_host=WORKSPACE)
    launcher.bind_owner_credential(refuse)
    assert launcher.owner_model_options("cursor-native") is None


def test_databricks_launcher_refuses_another_workspace() -> None:
    launcher = _launcher({"token": "owner-token", "workspace_host": "https://other.example.com"})
    with pytest.raises(OwnerCredentialMissingError, match="Reconnect Databricks"):
        launcher.owner_model_options("pi-native")


def test_databricks_launcher_reports_a_certain_empty_listing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from omnigent.models.databricks_harness_catalog import NoServableModels

    def listing(*_: Any, **__: Any) -> Any:
        raise NoServableModels("This workspace serves no Claude models to your account.")

    monkeypatch.setattr(
        "omnigent.models.databricks_harness_catalog.databricks_harness_model_options", listing
    )
    launcher = _launcher({"token": "owner-token", "workspace_host": WORKSPACE})
    with pytest.raises(NoOwnerModels, match="no Claude models"):
        launcher.owner_model_options("claude-native")

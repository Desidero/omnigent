"""Sub-agents follow their parent's provider only within its family and host."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from omnigent.entities import Conversation
from omnigent.errors import OmnigentError
from omnigent.server.routes._sessions.helpers import (
    _session_provider,
    _validated_provider_override,
)
from omnigent.spec.types import ApiKeyAuth, ExecutorSpec, ProviderAuth


def _conv(conv_id: str, **overrides: Any) -> Conversation:
    values: dict[str, Any] = {
        "id": conv_id,
        "root_conversation_id": "conv_parent",
        "created_at": 0,
        "updated_at": 0,
        "host_id": "host-a",
        "harness_override": "claude-native",
    }
    return Conversation(**{**values, **overrides})


def _provider(child: Conversation, *ancestors: Conversation) -> str | None:
    rows = {row.id: row for row in ancestors}
    return _session_provider(child, SimpleNamespace(get_conversation=rows.get))  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _harness_from_row(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "omnigent.server.routes.sessions._resolve_harness", lambda conv: conv.harness_override
    )


@pytest.mark.parametrize(
    "child_harness,child_host,expected",
    [
        ("claude-sdk", "host-a", "claude-max2"),
        ("claude-native", None, "claude-max2"),
        ("auto", None, "claude-max2"),
        ("codex", "host-a", None),
        ("claude-sdk", "host-b", None),
    ],
)
def test_child_follows_its_ancestors_provider_within_family_and_host(
    child_harness: str, child_host: str | None, expected: str | None
) -> None:
    root = _conv("conv_parent", provider_override="claude-max2")
    middle = _conv("conv_middle", parent_conversation_id="conv_parent", host_id=None)
    child = _conv(
        "conv_child",
        parent_conversation_id="conv_middle",
        host_id=child_host,
        harness_override=child_harness,
    )

    assert _provider(child, root, middle) == expected
    # Nothing is stored on the child, so it follows the ancestor's next switch.
    root = _conv("conv_parent", provider_override="claude-max1")
    assert _provider(child, root, middle) == (expected and "claude-max1")
    assert _provider(child, _conv("conv_parent"), middle) is None


def test_child_keeps_the_provider_chosen_for_it() -> None:
    parent = _conv("conv_parent", provider_override="claude-max1")
    chosen = _conv(
        "conv_child", parent_conversation_id="conv_parent", provider_override="claude-max2"
    )
    assert _provider(chosen, parent) == "claude-max2"
    # Older servers copied the parent's provider onto a child on its runner.
    copied = _conv(
        "conv_child",
        parent_conversation_id="conv_parent",
        provider_override="claude-max2",
        host_id=None,
    )
    assert _provider(copied, parent) == "claude-max1"
    # A fork has no host until it is bound, and keeps its choice meanwhile.
    fork = _conv("conv_fork", provider_override="claude-max2", host_id=None)
    assert _provider(fork) == "claude-max2"


_TARGET: dict[str, Any] = {
    "host_id": "host-a",
    "host_type": "external",
    "harness": "claude-native",
}


def _agent_with_auth(
    monkeypatch: pytest.MonkeyPatch, auth: object, **executor: Any
) -> SimpleNamespace:
    spec = SimpleNamespace(executor=ExecutorSpec(auth=auth, **executor))  # type: ignore[arg-type]
    cache = SimpleNamespace(load=lambda *_a, **_k: SimpleNamespace(spec=spec))
    monkeypatch.setattr("omnigent.runtime.get_agent_cache", lambda: cache)
    return SimpleNamespace(id="ag", name="pinned", bundle_location="x", session_id=None)


@pytest.mark.parametrize(
    "auth,executor,where",
    [
        (ApiKeyAuth(api_key="k"), {}, "auth"),
        (ProviderAuth(name="claude-max1"), {}, "auth"),
        (None, {"profile": "work"}, "profile"),
        (None, {"config": {"harness": "claude-native", "profile": "work"}}, "profile"),
    ],
)
def test_agent_pinning_another_credential_rejects_a_session_provider(
    monkeypatch: pytest.MonkeyPatch, auth: object, executor: dict[str, Any], where: str
) -> None:
    agent = _agent_with_auth(monkeypatch, auth, **executor)

    # Listed, so a client can leave out a project's account.
    assert ExecutorSpec(auth=auth, **executor).pins_credential  # type: ignore[arg-type]
    with pytest.raises(OmnigentError, match=f"pins its credential in executor.{where}"):
        _validated_provider_override("claude-max2", agent, **_TARGET)


def test_agent_pinning_the_same_provider_accepts_it(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent_with_auth(monkeypatch, ProviderAuth(name="claude-max2"))

    assert _validated_provider_override("claude-max2", agent, **_TARGET) == "claude-max2"


@pytest.mark.parametrize(
    "harness,accepted",
    [
        ("claude-native", True),
        ("claude_sdk", True),
        ("codex-native", True),
        ("codex", True),
        ("pi", False),
        ("pi-native", False),
        ("antigravity", False),
        ("antigravity-native", False),
        ("qwen", False),
        ("auto", False),
        (None, False),
    ],
)
def test_only_harnesses_that_honour_a_provider_accept_one(
    monkeypatch: pytest.MonkeyPatch, harness: str | None, accepted: bool
) -> None:
    agent = _agent_with_auth(monkeypatch, None)
    target = {**_TARGET, "harness": harness}

    if accepted:
        assert _validated_provider_override("max2", agent, **target) == "max2"
    else:
        with pytest.raises(OmnigentError, match="cannot run on a chosen provider"):
            _validated_provider_override("max2", agent, **target)


def test_an_agent_whose_pin_cannot_be_read_rejects_a_session_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent = _agent_with_auth(monkeypatch, None)

    def _unreadable(*_args: object, **_kwargs: object) -> None:
        raise OSError("bundle is gone")

    monkeypatch.setattr(
        "omnigent.runtime.get_agent_cache", lambda: SimpleNamespace(load=_unreadable)
    )
    with pytest.raises(OmnigentError, match="Cannot load agent"):
        _validated_provider_override("max2", agent, **_TARGET)

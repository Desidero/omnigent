"""Which status edges of a child on another account reach its parent's runner."""

from __future__ import annotations

import types
from typing import Any

import httpx
import pytest

from omnigent.entities.conversation import MessageData
from omnigent.server import child_status_relay
from omnigent.server.child_status_relay import (
    RunnerStatusRelay,
    forwarded_status_for_parent,
    relay_outcome_to_parent,
    runner_status_for_parent,
)


@pytest.mark.parametrize(
    ("data", "harness", "expected_outcome"),
    [
        ({"status": "idle", "turn_completed": True}, "claude-native", "completed"),
        # A Claude idle without its Stop hook may be a lull mid-turn.
        ({"status": "idle"}, "claude-native", None),
        ({"status": "idle"}, None, None),
        ({"status": "idle"}, "codex-native", "completed"),
        ({"status": "idle", "turn_outcome": "cancelled"}, "claude-native", "cancelled"),
        ({"status": "failed", "output": "boom"}, "claude-native", "failed"),
    ],
)
def test_a_forwarder_end_carries_its_outcome(
    data: dict[str, Any], harness: str | None, expected_outcome: str | None
) -> None:
    """The parent's runner cannot tell a lull from an end, so the outcome travels."""
    relayed = forwarded_status_for_parent(data, harness)

    if expected_outcome is None:
        assert relayed is None
    else:
        assert relayed == {**data, "turn_outcome": expected_outcome}


@pytest.mark.parametrize("status", ["running", "waiting"])
def test_a_forwarder_start_is_relayed_as_is(status: str) -> None:
    """A start edge is what the parent's launch reaper waits for."""
    assert forwarded_status_for_parent({"status": status}, "claude-native") == {"status": status}


@pytest.mark.parametrize(
    ("status", "harness", "turn_end", "expected"),
    [
        ("running", "claude-sdk", None, {"status": "running"}),
        # A Claude pane's start comes only from its activity watcher.
        ("running", "claude-native", None, {"status": "running"}),
        ("waiting", "claude-native", None, {"status": "waiting"}),
        # The pane's start after its prompt's delivery ended.
        ("running", "claude-native", "completed", {"status": "running"}),
        ("waiting", "claude-native", "completed", {"status": "waiting"}),
        # A native turn's end comes from its forwarder.
        ("idle", "claude-native", "completed", None),
        ("idle", "claude-sdk", None, None),
        (
            "idle",
            "claude-sdk",
            "completed",
            {
                "status": "idle",
                "turn_outcome": "completed",
                "turn_completed": True,
                "response_id": "resp_1",
            },
        ),
        (
            "waiting",
            "codex",
            "completed",
            {
                "status": "idle",
                "turn_outcome": "completed",
                "turn_completed": True,
                "response_id": "resp_1",
            },
        ),
        # A prompt the runner could not deliver to the pane fails the dispatch.
        (
            "idle",
            "claude-native",
            "cancelled",
            {"status": "idle", "turn_outcome": "cancelled", "response_id": "resp_1"},
        ),
        (
            "failed",
            "claude-native",
            "failed",
            {"status": "failed", "turn_outcome": "failed", "response_id": "resp_1"},
        ),
        (
            "failed",
            "claude-native",
            "cancelled",
            {"status": "idle", "turn_outcome": "cancelled", "response_id": "resp_1"},
        ),
        # A native pane's watcher status is a UI signal, not the turn's end, even
        # after its prompt's delivery completed.
        ("failed", "claude-native", None, None),
        ("failed", "claude-native", "completed", None),
        (
            "failed",
            "claude-sdk",
            None,
            {"status": "failed", "turn_outcome": "failed", "response_id": "resp_1"},
        ),
    ],
)
def test_a_runner_edge_settles_like_a_colocated_child(
    status: str, harness: str, turn_end: str | None, expected: dict[str, Any] | None
) -> None:
    """The same edges a co-located child's runner acts on, and no others."""
    event = {"type": "session.status", "status": status}

    assert (
        runner_status_for_parent(event, harness=harness, turn_end=turn_end, response_id="resp_1")
        == expected
    )


def test_a_runner_failure_names_its_error() -> None:
    """The parent reads why the child failed, as from a co-located child."""
    event = {"type": "session.status", "status": "failed", "error": {"message": "no quota"}}

    relayed = runner_status_for_parent(
        event, harness="claude-sdk", turn_end=None, response_id=None
    )

    assert relayed == {
        "status": "failed",
        "turn_outcome": "failed",
        "output": "Error: sub-agent turn failed: no quota",
    }


class _Store:
    """Conversation rows by id, and the child's messages newest first."""

    def __init__(self, *rows: Any, messages: list[Any] | None = None) -> None:
        self.rows = {row.id: row for row in rows}
        self.messages = messages or []

    def get_conversation(self, conversation_id: str, **_: object) -> Any:
        return self.rows.get(conversation_id)

    def list_items(self, *_: object, **__: object) -> Any:
        return types.SimpleNamespace(data=self.messages, has_more=False)


def _reply(response_id: str, text: str) -> Any:
    data = MessageData(
        role="assistant", agent="reviewer", content=[{"type": "output_text", "text": text}]
    )
    return types.SimpleNamespace(data=data, response_id=response_id)


def _row(conv_id: str, **fields: Any) -> Any:
    defaults = {
        "parent_conversation_id": None,
        "provider_override": None,
        "host_id": "host_1",
        "runner_id": None,
        "labels": {},
        "harness_override": "claude-sdk",
        "agent_id": None,
    }
    return types.SimpleNamespace(id=conv_id, **{**defaults, **fields})


async def test_a_sdk_child_turn_reaches_its_parents_runner_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Start, then one end per turn, though ``waiting`` and ``idle`` both follow it."""
    parent = _row("conv_parent", runner_id="runner_parent")
    child = _row(
        "conv_child",
        parent_conversation_id="conv_parent",
        provider_override="claude-max2",
        runner_id="runner_child",
    )
    posted: list[tuple[str, dict[str, Any]]] = []

    def _runner(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content)["data"]))
        return httpx.Response(204)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_runner), base_url="http://parent-runner"
    ) as parent_runner:

        async def _resolve(session_id: str, runner_router: object, **_: object) -> Any:
            assert session_id == "conv_parent"
            return parent_runner

        monkeypatch.setattr("omnigent.server.routes.sessions._get_runner_client", _resolve)
        monkeypatch.setattr(
            "omnigent.server.routes._sessions.orchestration._native_pane_harness",
            lambda conv: "claude-sdk",
        )
        store = _Store(parent, child, messages=[_reply("resp_1", "first answer")])
        relay = RunnerStatusRelay("conv_child", store)  # type: ignore[arg-type]

        await relay.on_status({"status": "running"}, turn_end=None, response_id=None)
        await relay.on_status({"status": "waiting"}, turn_end="completed", response_id="resp_1")
        await relay.on_status({"status": "idle"}, turn_end="completed", response_id="resp_1")
        # A second turn that wrote no text must not return the first turn's answer.
        await relay.on_status({"status": "running"}, turn_end=None, response_id=None)
        await relay.on_status({"status": "idle"}, turn_end="completed", response_id="resp_2")

    assert [path for path, _ in posted] == ["/v1/sessions/conv_child/events"] * 4
    assert [data["status"] for _, data in posted] == ["running", "idle", "running", "idle"]
    assert [data.get("output") for _, data in posted] == [None, "first answer", None, ""]
    assert posted[1][1]["turn_outcome"] == "completed"


async def test_a_pane_start_is_relayed_once_per_turn(monkeypatch: pytest.MonkeyPatch) -> None:
    """A Claude pane reports busy repeatedly; the parent needs one start per message."""
    parent = _row("conv_parent", runner_id="runner_parent")
    child = _row(
        "conv_child",
        parent_conversation_id="conv_parent",
        provider_override="claude-max2",
        runner_id="runner_child",
        harness_override="claude-native",
    )
    posted: list[dict[str, Any]] = []

    def _runner(request: httpx.Request) -> httpx.Response:
        import json

        posted.append(json.loads(request.content)["data"])
        return httpx.Response(204)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_runner), base_url="http://parent-runner"
    ) as parent_runner:

        async def _resolve(*_: object, **__: object) -> Any:
            return parent_runner

        monkeypatch.setattr("omnigent.server.routes.sessions._get_runner_client", _resolve)
        monkeypatch.setattr(
            "omnigent.server.routes._sessions.orchestration._native_pane_harness",
            lambda conv: "claude-native",
        )
        relay = RunnerStatusRelay("conv_child", _Store(parent, child))  # type: ignore[arg-type]

        for status in ("running", "running", "idle", "running"):
            await relay.on_status({"status": status}, turn_end=None, response_id=None)
        # The next message's turn, with no idle edge from the pane in between.
        relay.on_turn_start()
        for status in ("running", "running"):
            await relay.on_status({"status": status}, turn_end=None, response_id=None)

    assert posted == [{"status": "running"}] * 3


@pytest.mark.parametrize("refusal", [503, 429])
async def test_an_outcome_the_parent_did_not_take_is_retried(
    monkeypatch: pytest.MonkeyPatch, refusal: int
) -> None:
    """A parent's runner that is briefly away or busy still gets the child's stop."""
    parent = _row("conv_parent", runner_id="runner_parent")
    child = _row(
        "conv_child",
        parent_conversation_id="conv_parent",
        provider_override="claude-max2",
        runner_id="runner_child",
    )
    answers = [refusal, 204]
    posted: list[dict[str, Any]] = []

    def _runner(request: httpx.Request) -> httpx.Response:
        import json

        posted.append(json.loads(request.content)["data"])
        return httpx.Response(answers.pop(0))

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_runner), base_url="http://parent-runner"
    ) as parent_runner:

        async def _resolve(*_: object, **__: object) -> Any:
            return parent_runner

        monkeypatch.setattr("omnigent.server.routes.sessions._get_runner_client", _resolve)
        monkeypatch.setattr(child_status_relay, "_TERMINAL_RETRY_DELAYS_S", (0.0, 0.0))

        await relay_outcome_to_parent(
            child,
            _Store(parent, child),  # type: ignore[arg-type]
            None,
            {"status": "idle", "turn_outcome": "cancelled"},
        )
        for task in list(child_status_relay._retry_tasks):
            await task

    assert posted == [{"status": "idle", "turn_outcome": "cancelled"}] * 2
    assert answers == []


async def test_a_child_sharing_its_parents_runner_relays_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A co-located child's runner already holds the dispatch; a top-level session has none."""
    parent = _row("conv_parent", runner_id="runner_shared")
    child = _row(
        "conv_child",
        parent_conversation_id="conv_parent",
        provider_override="claude-max2",
        runner_id="runner_shared",
    )

    resolved: list[str] = []

    async def _resolve(session_id: str, *_: object, **__: object) -> None:
        resolved.append(session_id)

    monkeypatch.setattr("omnigent.server.routes.sessions._get_runner_client", _resolve)
    monkeypatch.setattr(
        "omnigent.server.routes._sessions.orchestration._native_pane_harness",
        lambda conv: "claude-sdk",
    )
    for row in (child, _row("conv_top")):
        store = _Store(parent, row)
        relay = RunnerStatusRelay(row.id, store)  # type: ignore[arg-type]

        await relay.on_status({"status": "running"}, turn_end=None, response_id=None)
        await relay.on_status({"status": "idle"}, turn_end="completed", response_id="resp_1")

    assert resolved == []

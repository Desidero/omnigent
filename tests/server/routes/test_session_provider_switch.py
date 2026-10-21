"""A running session switches provider by restarting its runner, now or after its turn."""

from __future__ import annotations

import asyncio
import dataclasses
from collections.abc import Sequence
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest

from omnigent.entities import Conversation
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.host.frames import CAP_SESSION_PROVIDER
from omnigent.server.child_status_relay import runs_in_own_account_runner
from omnigent.server.routes._sessions import orchestration
from omnigent.server.routes.sessions import routes_provider
from omnigent.server.schemas import SessionEventInput
from tests._helpers.polling import poll_until_async

_SHARED = "3f2a9c1d0b7e"
_ROWS = [
    {"name": "max1", "ready": True, "default": True, "switch_group": _SHARED},
    {"name": "max2", "ready": True, "default": False, "switch_group": _SHARED},
    {"name": "dbx", "ready": True, "default": False, "switch_group": _SHARED},
    {"name": "alt", "ready": True, "default": False, "switch_group": "9d8e7f6a5b4c"},
    {"name": "max3", "ready": False, "default": False, "switch_group": _SHARED},
]


class _Store:
    """The conversation-store calls a switch makes, over one session and its relatives."""

    def __init__(
        self,
        conv: Conversation,
        status: str = "idle",
        others: Sequence[tuple[Conversation, str]] = (),
    ) -> None:
        self.conv = conv
        self.status = status
        self.others = others
        self.reads: list[str] = []

    def get_conversation(self, session_id: str) -> Conversation | None:
        self.reads.append(session_id)
        rows = [self.conv, *(conv for conv, _status in self.others)]
        return next((conv for conv in rows if conv.id == session_id), None)

    def set_provider_override(self, session_id: str, provider: str | None) -> Conversation:
        self.conv = dataclasses.replace(self.conv, provider_override=provider)
        return self.conv

    def list_runner_session_statuses(
        self, runner_id: str, *, after: str | None = None, limit: int = 200
    ) -> list[tuple[str, str | None]]:
        rows = [(self.conv, self.status), *self.others]
        return [(conv.id, status) for conv, status in rows if conv.runner_id == runner_id]


def _unsent(sessions: dict[str, str]) -> httpx.Response:
    return httpx.Response(200, json={"unsent": sessions})


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> dict[str, list[Any]]:
    """Stub the host, runner and restart steps; record what the switch did."""
    recorded: dict[str, list[Any]] = {"stop": [], "wake": [], "stop_results": [], "unsent": []}

    async def stop(session_id: str, host_id: str, runner_id: str, *_a: Any) -> bool:
        recorded["stop"].append((session_id, host_id, runner_id))
        return recorded["stop_results"].pop(0) if recorded["stop_results"] else True

    async def wake(_state: Any, conv: Conversation, *_a: Any, **_k: Any) -> Conversation:
        recorded["wake"].append(conv.provider_override)
        return conv

    async def providers(**_k: Any) -> SimpleNamespace:
        return SimpleNamespace(status="ok", providers=_ROWS, error=None)

    async def answer(_request: httpx.Request) -> httpx.Response:
        reply = recorded["unsent"].pop(0) if recorded["unsent"] else {}
        return reply if isinstance(reply, httpx.Response) else _unsent(reply)

    async def runner_client(session_id: str, _router: Any) -> httpx.AsyncClient | None:
        if session_id == "conv_asleep":
            return None
        return httpx.AsyncClient(transport=httpx.MockTransport(answer), base_url="http://runner")

    async def exited(*_a: Any) -> None:
        return None

    monkeypatch.setattr(routes_provider, "_resolve_harness", lambda conv: conv.harness_override)
    monkeypatch.setattr(
        routes_provider, "_validated_provider_override", lambda value, *a, **k: value
    )
    monkeypatch.setattr(routes_provider, "request_host_providers", providers)
    monkeypatch.setattr(routes_provider, "_get_runner_client", runner_client)
    monkeypatch.setattr(routes_provider, "_stop_host_runner_intentionally", stop)
    monkeypatch.setattr(routes_provider, "_wait_for_runner_exit", exited)
    monkeypatch.setattr(routes_provider, "_is_native_terminal_session", lambda conv: True)
    monkeypatch.setattr("omnigent.server.routes.sessions.routes_core.wake_native_runner", wake)
    monkeypatch.setattr(routes_provider, "_pending_switches", {})
    monkeypatch.setattr(routes_provider, "_OUTPUT_POLL_S", 0.01)
    monkeypatch.setattr(routes_provider, "_TOOL_CALLS_POLL_S", 0.01)
    return recorded


def _conv(**overrides: Any) -> Conversation:
    values: dict[str, Any] = {
        "id": "conv_main",
        "root_conversation_id": "conv_main",
        "created_at": 0,
        "updated_at": 0,
        "host_id": "host-a",
        "runner_id": "runner-1",
        "agent_id": "agent-1",
        "harness_override": "claude-native",
    }
    values.update(overrides)
    return Conversation(**values)


def _app_state(launched_on: str | None) -> SimpleNamespace:
    """A server whose runner tunnel reports the provider it was launched on."""
    connection = SimpleNamespace(hello=SimpleNamespace(session_provider=launched_on))
    return SimpleNamespace(
        tunnel_registry=SimpleNamespace(get=lambda _runner_id: connection),
        host_registry=SimpleNamespace(),
    )


async def _switch(
    store: _Store, provider: str | None, *, online: bool = True, launched_on: str | None = None
) -> Any:
    host = SimpleNamespace(hello=SimpleNamespace(capabilities=[CAP_SESSION_PROVIDER]))
    result = await routes_provider.switch_session_provider(
        _app_state(launched_on),
        store.conv,
        provider,
        agent_store=SimpleNamespace(get=lambda agent_id: object()),
        conversation_store=store,  # type: ignore[arg-type]
        runner_router=None,
        host_registry=SimpleNamespace(get=lambda host_id: host if online else None),  # type: ignore[arg-type]
    )
    await asyncio.gather(*routes_provider._switch_tasks)
    return result


async def test_idle_session_restarts_on_the_new_account(calls: dict[str, list[Any]]) -> None:
    store = _Store(_conv())

    result = await _switch(store, "max2")

    assert (result.provider_override, result.applied) == ("max2", "now")
    assert store.conv.provider_override == "max2"
    assert calls["stop"] == [("conv_main", "host-a", "runner-1")]
    assert calls["wake"] == ["max2"]


async def test_busy_session_switches_once_its_turn_ends(calls: dict[str, list[Any]]) -> None:
    store = _Store(_conv(), status="running")

    result = await _switch(store, "dbx")

    assert result.applied == "after_turn"
    assert store.conv.provider_override == "dbx"
    assert calls["stop"] == []
    # Another busy edge leaves it waiting; the turn's end applies it.
    routes_provider.note_session_status("running")
    store.status = "waiting"
    routes_provider.note_session_status("idle")
    await asyncio.gather(*routes_provider._switch_tasks)
    assert calls["stop"] == []
    store.status = "idle"
    routes_provider.note_session_status("idle")
    await asyncio.gather(*routes_provider._switch_tasks)
    assert calls["stop"] == [("conv_main", "host-a", "runner-1")]
    assert calls["wake"] == ["dbx"]
    assert routes_provider._pending_switches == {}


async def test_session_without_a_runner_starts_on_the_new_account(
    calls: dict[str, list[Any]],
) -> None:
    store = _Store(_conv(id="conv_asleep", root_conversation_id="conv_asleep"))

    result = await _switch(store, "max2")

    assert result.applied == "now"
    assert store.conv.provider_override == "max2"
    assert calls["stop"] == []
    assert routes_provider._pending_switches == {}


async def test_a_refused_stop_keeps_the_switch_until_it_works(
    calls: dict[str, list[Any]],
) -> None:
    """The session must not run a turn on the account it is leaving."""
    store = _Store(_conv())
    calls["stop_results"] = [False, False]
    await _switch(store, "max2", launched_on="")
    assert calls["wake"] == []

    with pytest.raises(OmnigentError, match="still running on its previous account") as refused:
        await routes_provider.finish_switch_before_turn(
            _app_state(""),
            store.conv,
            store,  # type: ignore[arg-type]
            None,
        )
    assert refused.value.code == ErrorCode.RUNNER_UNAVAILABLE

    # Picking the same account again retries, and says so by restarting.
    result = await _switch(store, "max2", launched_on="")
    assert result.applied == "now"
    assert len(calls["stop"]) == 3
    assert calls["wake"] == ["max2"]
    assert routes_provider._pending_switches == {}


async def test_a_session_that_moves_during_its_restart_is_left_to_its_new_host(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    store = _Store(_conv(provider_override="max2"))
    state = _app_state("max1")

    async def move(*_a: Any) -> None:
        store.conv = dataclasses.replace(store.conv, host_id="host-b", runner_id=None)

    monkeypatch.setattr(routes_provider, "_wait_for_runner_exit", move)
    conv = await routes_provider.finish_switch_before_turn(state, store.conv, store, None)  # type: ignore[arg-type]

    assert calls["stop"] == [("conv_main", "host-a", "runner-1")]
    assert (conv.host_id, calls["wake"]) == ("host-b", [])


@pytest.mark.parametrize("trigger", ["reconnect", "message", "same-account"])
@pytest.mark.parametrize("status", ["idle", "running"])
async def test_a_switch_survives_a_server_restart(
    calls: dict[str, list[Any]], trigger: str, status: str
) -> None:
    """A new server process sees the saved account and what the runner reports."""
    store = _Store(_conv(provider_override="max2"), status=status)
    state = _app_state("max1")

    if trigger == "reconnect":
        await routes_provider.note_runner_connected(
            state,
            [store.conv],
            store,  # type: ignore[arg-type]
            None,
            state.host_registry,
        )
    elif trigger == "message":
        await routes_provider.finish_switch_before_turn(state, store.conv, store, None)  # type: ignore[arg-type]
    else:
        result = await _switch(store, "max2", launched_on="max1")
        assert result.applied == ("now" if status == "idle" else "after_turn")
    await asyncio.gather(*routes_provider._switch_tasks)

    if status == "running":
        assert calls["stop"] == []
        store.status = "idle"
        routes_provider.note_session_status("idle")
        await asyncio.gather(*routes_provider._switch_tasks)
    assert calls["stop"] == [("conv_main", "host-a", "runner-1")]
    assert calls["wake"] == ["max2"]


@pytest.mark.parametrize("launched_on", ["max2", None], ids=["same-account", "older-runner"])
async def test_a_runner_on_the_saved_account_is_left_alone(
    calls: dict[str, list[Any]], launched_on: str | None
) -> None:
    store = _Store(_conv(provider_override="max2"))
    state = _app_state(launched_on)

    await routes_provider.note_runner_connected(
        state,
        [store.conv],
        store,  # type: ignore[arg-type]
        None,
        state.host_registry,
    )
    conv = await routes_provider.finish_switch_before_turn(state, store.conv, store, None)  # type: ignore[arg-type]
    result = await _switch(store, "max2", launched_on=launched_on)

    assert (conv, result.applied) == (store.conv, "now")
    assert calls["stop"] == []


async def test_a_reconnect_reads_no_row_per_sub_agent(calls: dict[str, list[Any]]) -> None:
    """The connecting runner's sessions are loaded already, however many there are."""
    children = [
        _conv(id=f"conv_{n}", parent_conversation_id="conv_main", host_id=None) for n in range(50)
    ]
    store = _Store(_conv(provider_override="max2"), others=[(child, "idle") for child in children])
    state = _app_state("max2")

    await routes_provider.note_runner_connected(
        state,
        [*children, store.conv],
        store,  # type: ignore[arg-type]
        None,
        state.host_registry,
    )

    assert store.reads == []
    assert calls["stop"] == []


async def test_a_turn_waits_for_the_restart_under_way(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A message sent right after the switch must not reach the old runner."""
    store = _Store(_conv(provider_override="max2"))
    gone = asyncio.Event()

    async def exited(*_a: Any) -> None:
        await gone.wait()

    monkeypatch.setattr(routes_provider, "_wait_for_runner_exit", exited)
    state = _app_state("max1")
    turns = [
        asyncio.create_task(
            routes_provider.finish_switch_before_turn(state, store.conv, store, None)  # type: ignore[arg-type]
        )
        for _ in range(2)
    ]
    await asyncio.sleep(0.05)
    assert not any(turn.done() for turn in turns)
    # The stop has interrupted the pane, which must not let a turn through.
    store.status = "running"
    turns.append(
        asyncio.create_task(
            routes_provider.finish_switch_before_turn(state, store.conv, store, None)  # type: ignore[arg-type]
        )
    )
    await asyncio.sleep(0.05)
    assert not turns[-1].done()
    gone.set()
    await asyncio.gather(*turns)

    assert len(calls["stop"]) == 1
    assert calls["wake"] == ["max2"]


async def test_a_child_on_its_parents_runner_is_judged_by_the_parents_account(
    calls: dict[str, list[Any]],
) -> None:
    """A Codex child has no Claude account of its own, but its runner was launched on one."""
    parent = _conv(provider_override="max2")
    child = _conv(
        id="conv_child",
        parent_conversation_id="conv_main",
        host_id=None,
        harness_override="codex-native",
    )
    store = _Store(parent)

    kept = await routes_provider.finish_switch_before_turn(
        _app_state("max2"),
        child,
        store,  # type: ignore[arg-type]
        None,
    )
    assert (kept, calls["stop"]) == (child, [])

    await routes_provider.finish_switch_before_turn(
        _app_state("max1"),
        child,
        store,  # type: ignore[arg-type]
        None,
    )
    assert calls["stop"] == [("conv_main", "host-a", "runner-1")]


async def test_a_turn_is_refused_while_a_switch_waits_for_another_session(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """It would start on the old account; picking that account again lifts the wait."""
    child = _conv(
        id="conv_child",
        parent_conversation_id="conv_main",
        host_id=None,
        title="researcher:auth",
    )
    store = _Store(_conv(), others=[(child, "running")])
    assert (await _switch(store, "max2", launched_on="")).applied == "after_turn"

    async def refuse(conv: Conversation, **kwargs: Any) -> None:
        await routes_provider.refuse_turn_before_switch(conv, store, **kwargs)  # type: ignore[arg-type]

    # The caller's row may still name the runner this session was on before.
    for conv in (store.conv, dataclasses.replace(store.conv, runner_id="runner-0")):
        with pytest.raises(routes_provider.SwitchPendingError) as refused:
            await refuse(conv)
        assert refused.value.code == ErrorCode.CONFLICT
        assert "switch to account 'max2' until 'researcher:auth' is done" in refused.value.message
    # A turn may be steered, and the work in progress may go on by itself.
    await refuse(child)
    await refuse(store.conv, own_traffic=True)

    # Every sender of a prompt goes through one of these two.
    with pytest.raises(routes_provider.SwitchPendingError):
        await orchestration._dispatch_session_event_to_runner_impl(
            "conv_main",
            store.conv,
            SessionEventInput(type="message", data={}),
            store,  # type: ignore[arg-type]
            AsyncMock(),
            agent_name=None,
            file_store=None,
            artifact_store=None,
            created_by=None,
            factory=None,
        )
    dispatch = AsyncMock()
    monkeypatch.setattr(orchestration, "_get_runner_client", AsyncMock())
    monkeypatch.setattr(orchestration, "_ensure_runner_relay", lambda *_a, **_k: None)
    monkeypatch.setattr(orchestration, "_dispatch_session_event_to_runner", dispatch)
    assert await orchestration._wake_parent_for_blocked_child(
        "conv_main",
        child,
        "blocked",
        conversation_store=store,  # type: ignore[arg-type]
        runner_router=None,
    )
    assert dispatch.await_args is not None and dispatch.await_args.kwargs["own_traffic"] is True

    assert (await _switch(store, None, launched_on="")).applied == "now"
    await refuse(store.conv)
    assert routes_provider._pending_switches == {}
    assert calls["stop"] == []


@pytest.mark.parametrize("saved", [None, "max1"])
async def test_picking_the_default_again_cancels_a_waiting_switch(
    calls: dict[str, list[Any]], saved: str | None
) -> None:
    """The runner never left it, whether the session saved it by name or not at all."""
    store = _Store(_conv(provider_override=saved), status="running")
    assert (await _switch(store, "max2", launched_on="max1")).applied == "after_turn"

    result = await _switch(store, None, launched_on="max1")

    assert (result.provider_override, result.applied) == ("max1", "now")
    assert routes_provider._pending_switches == {}
    assert calls["stop"] == []


async def test_a_sub_agents_default_is_checked_like_a_named_account(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The default is saved by name, so an agent with its own credential refuses it too."""

    def refuse(name: str | None, *_a: Any, **_k: Any) -> str | None:
        if name is not None:
            raise OmnigentError(f"pins its own credential, not {name}", code="invalid_input")
        return None

    monkeypatch.setattr(routes_provider, "_validated_provider_override", refuse)
    child = _conv(id="conv_child", parent_conversation_id="conv_main", runner_id="runner-child")
    store = _Store(child, others=[(_conv(provider_override="max2"), "idle")])

    with pytest.raises(OmnigentError, match="not max1"):
        await _switch(store, None)

    assert store.conv.provider_override is None
    assert calls["stop"] == []


async def test_the_default_of_a_sub_agent_is_saved_by_name(calls: dict[str, list[Any]]) -> None:
    """Without a saved provider it would follow its parent's account, not the host's default."""
    parent = _conv(provider_override="max2", runner_id="runner-parent")
    child = _conv(
        id="conv_child",
        root_conversation_id="conv_main",
        parent_conversation_id="conv_main",
        provider_override="max2",
    )
    store = _Store(child, others=[(parent, "idle")])

    result = await _switch(store, None, launched_on="max2")

    assert (result.provider_override, result.applied) == ("max1", "now")
    assert runs_in_own_account_runner(store.conv)
    assert calls["stop"] == [("conv_child", "host-a", "runner-1")]
    assert calls["wake"] == ["max1"]


async def test_a_child_on_its_parents_runner_cannot_switch_it(calls: dict[str, list[Any]]) -> None:
    child = _conv(id="conv_child", parent_conversation_id="conv_main")
    store = _Store(child, others=[(_conv(), "idle")])

    with pytest.raises(OmnigentError, match="runs on another session's runner"):
        await _switch(store, "max2")

    assert store.conv.provider_override is None
    assert calls["stop"] == []


async def test_switching_back_to_the_host_default(calls: dict[str, list[Any]]) -> None:
    store = _Store(_conv(provider_override="max2"))

    result = await _switch(store, None)

    assert result.provider_override is None
    assert calls["wake"] == [None]


@pytest.mark.parametrize(
    "conv_overrides,provider,online,message",
    [
        ({}, "alt", True, "keeps a separate login"),
        ({}, "max3", True, "'max3' cannot be used"),
        ({}, "gone", True, "not configured"),
        ({"harness_override": "codex-native"}, "max2", True, "Only Claude sessions"),
        ({}, "max2", False, "host is offline"),
        ({"provider_override": "alt"}, "max2", True, "keeps a separate login"),
        # Renamed in the host's config: its login directory is unknown.
        ({"provider_override": "renamed"}, "max2", True, "'renamed' is no longer configured"),
        ({"provider_override": "renamed"}, None, True, "'renamed' is no longer configured"),
    ],
)
async def test_switch_refuses_providers_it_cannot_resume_on(
    calls: dict[str, list[Any]],
    conv_overrides: dict[str, Any],
    provider: str,
    online: bool,
    message: str,
) -> None:
    store = _Store(_conv(**conv_overrides))
    before = store.conv.provider_override

    with pytest.raises(OmnigentError, match=message) as failure:
        await _switch(store, provider, online=online)

    assert failure.value.code in {ErrorCode.INVALID_INPUT, ErrorCode.RUNNER_UNAVAILABLE}
    assert store.conv.provider_override == before
    assert calls["stop"] == []


def _pending(store: _Store) -> routes_provider._PendingSwitch:
    return routes_provider._pending_switches[store.conv.runner_id or ""]


async def _settling(calls: dict[str, list[Any]], store: _Store) -> asyncio.Task[Any]:
    """Start a switch whose idle runner has a reply it never manages to send."""
    calls["unsent"] = [{"conv_main": "transcript"}] * 10_000
    switching = asyncio.create_task(_switch(store, "max2", launched_on="max1"))
    await asyncio.sleep(0.05)
    assert calls["stop"] == []
    return switching


async def test_the_runner_is_kept_until_it_has_sent_everything(
    calls: dict[str, list[Any]],
) -> None:
    """A runner that can't answer for a moment might still hold output."""
    calls["unsent"] = [
        {"conv_main": "turn end"},
        httpx.Response(502),
        {"conv_main": "transcript"},
        {"conv_child": "wake"},
    ]

    await _switch(_Store(_conv()), "max2", launched_on="max1")

    assert calls["unsent"] == []
    assert len(calls["stop"]) == 1
    assert calls["wake"] == ["max2"]


async def test_work_that_starts_meanwhile_puts_the_restart_off(
    calls: dict[str, list[Any]],
) -> None:
    store = _Store(_conv())
    switching = await _settling(calls, store)

    store.status = "running"
    await switching
    assert calls["stop"] == []
    assert not _pending(store).restarting

    store.status = "idle"
    calls["unsent"].clear()
    await routes_provider._apply_ready_switches()
    assert len(calls["stop"]) == 1
    assert calls["wake"] == ["max2"]


async def test_a_switch_can_be_cancelled_while_output_is_sent(
    calls: dict[str, list[Any]],
) -> None:
    store = _Store(_conv(provider_override="max1"))
    switching = await _settling(calls, store)

    await _switch(store, "max1", launched_on="max1")
    await switching

    assert calls["stop"] == calls["wake"] == []
    assert routes_provider._pending_switches == {}


async def test_only_a_persons_message_waits_for_the_output(
    calls: dict[str, list[Any]],
) -> None:
    """A finished sub-agent's wake is output itself, so waiting for the rest would deadlock."""
    store = _Store(_conv())
    switching = await _settling(calls, store)
    state = _app_state("max1")

    async def turn(*, own_traffic: bool) -> Conversation:
        return await routes_provider.finish_switch_before_turn(
            state,
            store.conv,
            store,  # type: ignore[arg-type]
            None,
            own_traffic=own_traffic,
        )

    await asyncio.wait_for(turn(own_traffic=True), 1.0)
    message = asyncio.create_task(turn(own_traffic=False))
    await asyncio.sleep(0.05)
    assert not message.done()
    assert calls["stop"] == []

    calls["unsent"].clear()
    await asyncio.gather(message, switching)
    assert len(calls["stop"]) == 1
    assert calls["wake"] == ["max2"]


@pytest.mark.parametrize("answer", ["unsent", "old-runner", "silent"])
async def test_a_switch_never_waits_forever_for_output(
    calls: dict[str, list[Any]],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    answer: str,
) -> None:
    """Output that can't be sent, an older runner, and one that stopped answering."""
    bound = "_UNREPORTED_OUTPUT_TIMEOUT_S" if answer == "old-runner" else "_OUTPUT_TIMEOUT_S"
    monkeypatch.setattr(routes_provider, bound, 0.05)
    monkeypatch.setattr(routes_provider, "_OUTPUT_REQUEST_TIMEOUT_S", 0.02)
    reply = httpx.Response(404) if answer == "old-runner" else {"conv_main": "transcript"}
    calls["unsent"] = [reply] * 10_000
    if answer == "silent":

        async def never(*_a: Any, **_k: Any) -> None:
            await asyncio.Event().wait()

        client = SimpleNamespace(get=never)
        monkeypatch.setattr(routes_provider, "_get_runner_client", AsyncMock(return_value=client))

    await asyncio.wait_for(_switch(_Store(_conv()), "max2", launched_on="max1"), 5.0)

    assert len(calls["stop"]) == 1
    assert "without its output confirmed" in caplog.text


@pytest.mark.parametrize(
    ("target", "refusal"),
    [
        ("alt2", None),
        ("max2", "keeps a separate login"),
        (None, "keeps a separate login"),
    ],
)
async def test_a_following_sub_agent_is_judged_by_its_parents_login_directory(
    calls: dict[str, list[Any]],
    monkeypatch: pytest.MonkeyPatch,
    target: str | None,
    refusal: str | None,
) -> None:
    """It has a runner but no account of its own, so its conversation is in its parent's."""
    alt2 = {"name": "alt2", "ready": True, "default": False, "switch_group": "9d8e7f6a5b4c"}
    monkeypatch.setitem(globals(), "_ROWS", [*_ROWS, alt2])
    parent = _conv(id="conv_parent", runner_id="runner-of-parent", provider_override="alt")
    child = _conv(id="conv_child", parent_conversation_id="conv_parent")
    store = _Store(child, others=[(parent, "idle")])

    if refusal is None:
        await _switch(store, target, launched_on="alt")
        assert calls["wake"] == [target]
        return
    with pytest.raises(OmnigentError, match=refusal):
        await _switch(store, target, launched_on="alt")
    assert store.conv.provider_override is None
    assert calls["stop"] == []


async def test_a_following_sub_agent_cannot_leave_a_removed_account(
    calls: dict[str, list[Any]],
) -> None:
    parent = _conv(id="conv_parent", runner_id="runner-of-parent", provider_override="gone")
    child = _conv(id="conv_child", parent_conversation_id="conv_parent")
    store = _Store(child, others=[(parent, "idle")])

    with pytest.raises(OmnigentError, match="'gone' is no longer configured"):
        await _switch(store, "max2", launched_on="gone")
    assert calls["stop"] == []


async def test_a_message_that_never_arrives_does_not_hold_the_switch_forever(
    calls: dict[str, list[Any]],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(routes_provider, "_OUTPUT_TIMEOUT_S", 0.05)

    with orchestration._mark_forward_in_flight("conv_main"):
        await asyncio.wait_for(_switch(_Store(_conv()), "max2", launched_on="max1"), 5.0)

    assert len(calls["stop"]) == 1
    assert "{'conv_main': 'message'}" in caplog.text


async def test_a_switch_waits_for_a_background_tool_call_however_long_it_takes(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The agent was promised a notice when it finishes, and its runner is what sends it."""
    monkeypatch.setattr(routes_provider, "_OUTPUT_TIMEOUT_S", 0.05)
    child = _conv(id="conv_child", parent_conversation_id="conv_main", title="researcher:auth")
    store = _Store(_conv(), others=[(child, "idle")])
    calling = httpx.Response(200, json={"unsent": {}, "tool_calls": ["conv_child"]})
    calls["unsent"] = [calling] * 10_000

    switching = asyncio.create_task(_switch(store, "max2", launched_on="max1"))
    await asyncio.sleep(0.3)
    assert calls["stop"] == []

    # A person's message is refused at once instead of waiting with the switch.
    conv = await asyncio.wait_for(
        routes_provider.finish_switch_before_turn(
            _app_state("max1"),
            store.conv,
            store,  # type: ignore[arg-type]
            None,
        ),
        1.0,
    )
    with pytest.raises(
        routes_provider.SwitchPendingError,
        match="until the background tool call in 'researcher:auth' is done",
    ):
        await routes_provider.refuse_turn_before_switch(conv, store)  # type: ignore[arg-type]
    # Later idle edges must not each leave another task polling the runner.
    for _ in range(5):
        routes_provider.note_session_status("idle")
    await poll_until_async(lambda: len(routes_provider._switch_tasks) == 1, timeout_s=5)

    calls["unsent"].clear()
    result = await asyncio.wait_for(switching, 5.0)
    assert result.applied == "after_turn"
    # Any of the tasks may be the one that polls, and *switching* only awaits the first.
    await poll_until_async(lambda: not routes_provider._switch_tasks, timeout_s=5)
    assert len(calls["stop"]) == 1
    assert calls["wake"] == ["max2"]


@pytest.mark.parametrize("status", ["idle", "running"])
async def test_a_switch_says_which_background_shells_it_stops(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    """A dev server may never end, so shells don't hold the switch; they end with the runner."""
    shells: dict[str, int] = {"conv_main": 2, "conv_child": 1, "conv_elsewhere": 4}
    cleared: list[tuple[str, int]] = []
    monkeypatch.setattr(routes_provider, "_session_background_task_count_cache", shells)
    monkeypatch.setattr(
        routes_provider,
        "_set_background_tasks",
        lambda session_id, count, _tasks: cleared.append((session_id, count)),
    )
    child = _conv(id="conv_child", parent_conversation_id="conv_main")
    store = _Store(_conv(), status, others=[(child, "idle")])

    result = await _switch(store, "max2", launched_on="max1")

    assert result.stops_background_tasks == 3
    if status == "running":
        assert (calls["stop"], cleared) == ([], [])
        store.status = "idle"
        await routes_provider._apply_ready_switches()
    assert len(calls["stop"]) == 1
    assert cleared == [("conv_main", 0), ("conv_child", 0)]


async def test_staying_on_the_account_stops_nothing(
    calls: dict[str, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes_provider, "_session_background_task_count_cache", {"conv_main": 2})
    result = await _switch(_Store(_conv(provider_override="max1")), "max1", launched_on="max1")
    assert (result.applied, result.stops_background_tasks) == ("now", 0)

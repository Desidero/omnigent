"""Switching a session's account over HTTP, with real permissions, stores and host frames."""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator, Callable
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from omnigent.host.frames import (
    CAP_SESSION_PROVIDER,
    HostHelloFrame,
    HostLaunchRunnerFrame,
    HostProvidersFrame,
    HostProvidersResultFrame,
    HostRunnerStatusFrame,
    HostStatFrame,
    HostStopRunnerFrame,
    decode_host_frame,
)
from omnigent.runner.identity import RUNNER_TUNNEL_TOKEN_HEADER, token_bound_runner_id
from omnigent.runner.transports.ws_tunnel.transport import WSTunnelTransport
from omnigent.server.auth import LEVEL_EDIT, LEVEL_MANAGE, LEVEL_READ
from omnigent.server.routes._sessions.common import _session_status_cache
from omnigent.server.routes.sessions import ensure_runner_connected, routes_provider
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.host_store import HostStore
from omnigent.stores.permission_store.sqlalchemy_store import SqlAlchemyPermissionStore
from tests._helpers.polling import poll_until_async
from tests.budgets import budget
from tests.server.helpers import create_test_agent, register_test_runner
from tests.server.integration.test_runner_tunnel_route import _connect_route, _send_hello

pytestmark = pytest.mark.asyncio

_HOST_ID = "b4d81b1a6812ae1cf32221c5a2a70ba0"
_RUNNER_TOKEN = "token-of-the-runner-on-max1"
_RUNNER_ID = token_bound_runner_id(_RUNNER_TOKEN)
_OWNER = "alice@example.com"


def _account(name: str, *, default: bool = False) -> dict[str, str | bool | None]:
    return {
        "name": name,
        "kind": "subscription",
        "label": name,
        "default": default,
        "ready": True,
        "switch_group": "shared",
    }


def _runner_response(request: httpx.Request) -> httpx.Response:
    """Answer as an idle runner whose output is all on the server."""
    if request.url.path == "/v1/unsent-output":
        return httpx.Response(200, json={"unsent": {}})
    return httpx.Response(202, json={})


class _Host:
    """Alice's connected host: lists two accounts, stops runners, records launches."""

    def __init__(self, app: FastAPI) -> None:
        self._app = app
        self.stop_status = "stopped"
        self.stopped: list[str] = []
        self.on_stop: Callable[[], None] = lambda: None
        self.launches: asyncio.Queue[HostLaunchRunnerFrame] = asyncio.Queue()
        self._conn = app.state.host_registry.register(
            _HOST_ID,
            AsyncMock(),
            HostHelloFrame(
                version="test",
                frame_protocol_version=1,
                name="laptop",
                capabilities=[CAP_SESSION_PROVIDER],
            ),
            owner=_OWNER,
        )

    async def serve(self) -> None:
        while True:
            frame = decode_host_frame((await self._conn.outbound_queue.get()).data)
            if isinstance(frame, HostProvidersFrame):
                rows = [_account("max1", default=True), _account("max2")]
                self._conn.pending_providers[frame.request_id].set_result(
                    HostProvidersResultFrame(frame.request_id, "ok", providers=rows)
                )
            elif isinstance(frame, HostStopRunnerFrame):
                self.stopped.append(frame.runner_id)
                if self.stop_status == "stopped":
                    self.on_stop()
                    self._app.state.tunnel_registry.deregister(frame.runner_id)
                self._conn.pending_stops.pop(frame.request_id).set_result(
                    {"status": self.stop_status, "error": None}
                )
            elif isinstance(frame, HostRunnerStatusFrame):
                self._conn.pending_runner_status[frame.request_id].set_result({"status": "dead"})
            elif isinstance(frame, HostLaunchRunnerFrame):
                await self.launches.put(frame)
            else:
                assert not isinstance(frame, HostStatFrame), "a relaunch skips the create's checks"


@pytest_asyncio.fixture
async def host(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[_Host]:
    async def answer(_transport: object, request: httpx.Request) -> httpx.Response:
        return _runner_response(request)

    monkeypatch.setattr(WSTunnelTransport, "handle_async_request", answer)
    HostStore(db_uri).upsert_on_connect(_HOST_ID, "laptop", _OWNER)
    connected = _Host(auth_app)
    serving = asyncio.create_task(connected.serve())
    yield connected
    serving.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await serving


async def _session(
    app: FastAPI,
    client: httpx.AsyncClient,
    db_uri: str,
    *,
    provider: str | None = None,
    launched_on: str | None = None,
    harness: str = "claude-native",
) -> str:
    """Create Alice's idle Claude session, with a live runner when *launched_on* is given."""
    agent = await create_test_agent(
        client,
        executor={"type": "omnigent", "config": {"harness": harness}},
        user=_OWNER,
    )
    created = await client.post(
        "/v1/sessions", json={"agent_id": agent["id"]}, headers={"X-Forwarded-Email": _OWNER}
    )
    assert created.status_code == 201, created.text
    session_id = str(created.json()["id"])
    _bind(app, db_uri, session_id, provider=provider, launched_on=launched_on)
    return session_id


def _bind(
    app: FastAPI,
    db_uri: str,
    session_id: str,
    *,
    provider: str | None,
    launched_on: str | None,
    runner_id: str = _RUNNER_ID,
) -> None:
    """Put the session on Alice's host, and on a live runner when *launched_on* is given."""
    store = SqlAlchemyConversationStore(db_uri)
    store.set_host_id(session_id, _HOST_ID, "/work/repo")
    store.set_provider_override(session_id, provider)
    if launched_on is not None:
        store.replace_runner_id(session_id, runner_id)
        register_test_runner(app, runner_id, owner=_OWNER)
        app.state.tunnel_registry.get(runner_id).hello.session_provider = launched_on


def _add_child(
    db_uri: str, parent_id: str, *, title: str = "researcher:auth", harness: str | None = None
) -> str:
    """Add a sub-agent of *parent_id*, on its runner."""
    store = SqlAlchemyConversationStore(db_uri)
    parent = store.get_conversation(parent_id)
    assert parent is not None
    child = store.create_conversation(
        kind="sub_agent",
        title=title,
        parent_conversation_id=parent_id,
        agent_id=parent.agent_id,
        runner_id=parent.runner_id,
        harness_override=harness,
    )
    return child.id


@pytest.mark.parametrize("level", [None, LEVEL_READ, LEVEL_EDIT, LEVEL_MANAGE])
async def test_only_the_owner_can_change_which_account_pays(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,
    level: int | None,
) -> None:
    session_id = await _session(auth_app, auth_client, db_uri)
    store = SqlAlchemyConversationStore(db_uri)
    if level is not None:
        permissions = SqlAlchemyPermissionStore(db_uri)
        permissions.ensure_user("bob@example.com")
        permissions.grant("bob@example.com", session_id, level)

    async def switch(user: str) -> httpx.Response:
        return await auth_client.post(
            f"/v1/sessions/{session_id}/provider",
            json={"provider": "max2"},
            headers={"X-Forwarded-Email": user},
        )

    refused = await switch("bob@example.com")
    assert refused.status_code == (404 if level is None else 403), refused.text
    unchanged = store.get_conversation(session_id)
    assert unchanged is not None and unchanged.provider_override is None

    allowed = await switch(_OWNER)
    assert allowed.status_code == 200, allowed.text
    assert allowed.json() == {
        "provider_override": "max2",
        "applied": "now",
        "stops_background_tasks": 0,
    }
    switched = store.get_conversation(session_id)
    assert switched is not None and switched.provider_override == "max2"


async def test_a_message_restarts_a_runner_left_on_the_previous_account(
    auth_app: FastAPI, auth_client: httpx.AsyncClient, db_uri: str, host: _Host
) -> None:
    """The server restarted mid-switch, so only the runner's report shows the mismatch."""
    session_id = await _session(auth_app, auth_client, db_uri, provider="max2", launched_on="max1")

    async def send() -> httpx.Response:
        return await auth_client.post(
            f"/v1/sessions/{session_id}/events",
            json={
                "type": "message",
                "data": {"role": "user", "content": [{"type": "input_text", "text": "hello"}]},
            },
            headers={"X-Forwarded-Email": _OWNER},
        )

    host.stop_status = "failed"
    refused = await send()
    assert refused.status_code == 503, refused.text
    assert "previous account" in refused.json()["error"]["message"]
    assert host.launches.empty()

    host.stop_status = "stopped"
    message = asyncio.create_task(send())
    try:
        launch = await asyncio.wait_for(host.launches.get(), budget(20.0))
    finally:
        message.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await message
    assert set(host.stopped) == {_RUNNER_ID}
    assert (launch.session_id, launch.provider) == (session_id, "max2")


async def test_a_sub_agent_back_on_default_leaves_its_parents_account(
    auth_app: FastAPI, auth_client: httpx.AsyncClient, db_uri: str, host: _Host
) -> None:
    parent_id = await _session(auth_app, auth_client, db_uri, provider="max2", launched_on="max2")
    child_id = _add_child(db_uri, parent_id)
    _bind(
        auth_app,
        db_uri,
        child_id,
        provider="max2",
        launched_on="max2",
        runner_id="runner-of-child",
    )

    switched = await auth_client.post(
        f"/v1/sessions/{child_id}/provider",
        json={"provider": None},
        headers={"X-Forwarded-Email": _OWNER},
    )

    assert switched.status_code == 200, switched.text
    assert switched.json() == {
        "provider_override": "max1",
        "applied": "now",
        "stops_background_tasks": 0,
    }
    launch = await asyncio.wait_for(host.launches.get(), budget(20.0))
    assert (launch.session_id, launch.provider) == (child_id, "max1")
    assert set(host.stopped) == {"runner-of-child"}


async def test_no_turn_starts_while_a_switch_waits_for_another_session(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Neither a message nor a new sub-agent's first one runs on the account being left."""
    runner_requests: list[tuple[str, str]] = []

    async def answer(_transport: object, request: httpx.Request) -> httpx.Response:
        runner_requests.append((request.method, request.url.path))
        return _runner_response(request)

    monkeypatch.setattr(WSTunnelTransport, "handle_async_request", answer)
    session_id = await _session(auth_app, auth_client, db_uri, launched_on="")
    child_id = _add_child(db_uri, session_id)
    store = SqlAlchemyConversationStore(db_uri)
    store.set_session_live_status(child_id, "running")
    headers = {"X-Forwarded-Email": _OWNER}
    message = {
        "type": "message",
        "data": {"role": "user", "content": [{"type": "input_text", "text": "hello"}]},
    }

    async def switch(provider: str | None) -> dict[str, str | None]:
        response = await auth_client.post(
            f"/v1/sessions/{session_id}/provider", json={"provider": provider}, headers=headers
        )
        assert response.status_code == 200, response.text
        return response.json()

    assert (await switch("max2"))["applied"] == "after_turn"
    sent = await auth_client.post(
        f"/v1/sessions/{session_id}/events", json=message, headers=headers
    )
    parent = store.get_conversation(session_id)
    assert parent is not None
    created = await auth_client.post(
        "/v1/sessions",
        json={
            "agent_id": parent.agent_id,
            "parent_session_id": session_id,
            "title": "researcher:second",
            "initial_items": [message],
        },
        headers=headers,
    )

    for refused in (sent, created):
        assert refused.status_code == 409, refused.text
        assert "until 'researcher:auth' is done" in refused.json()["error"]["message"]
    items = await auth_client.get(f"/v1/sessions/{session_id}/items", headers=headers)
    assert items.json()["data"] == []
    children = await auth_client.get(f"/v1/sessions/{session_id}/child_sessions", headers=headers)
    assert [child["id"] for child in children.json()["data"]] == [child_id]
    assert not [path for method, path in runner_requests if method == "POST"]

    assert await switch(None) == {
        "provider_override": None,
        "applied": "now",
        "stops_background_tasks": 0,
    }
    store.set_session_live_status(child_id, "idle")
    assert host.stopped == []


@pytest.mark.parametrize(
    ("sent", "harness"),
    [("message", "claude-sdk"), ("slash_command", "claude-sdk"), ("compact", "claude-native")],
)
async def test_input_let_through_just_before_a_switch_reaches_the_runner(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,
    monkeypatch: pytest.MonkeyPatch,
    sent: str,
    harness: str,
) -> None:
    """The session still counts as idle while its runner is being handed the input."""
    session_id = await _session(
        auth_app, auth_client, db_uri, provider="max1", launched_on="max1", harness=harness
    )
    arriving, taken = asyncio.Event(), asyncio.Event()

    async def answer(_transport: object, request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == f"/v1/sessions/{session_id}/events":
            # A skill command reaches the runner as a message.
            if json.loads(await request.aread())["type"] in (sent, "message"):
                arriving.set()
                await taken.wait()
                _session_status_cache[session_id] = "running"
                return httpx.Response(200 if sent == "compact" else 202, json={})
        if request.url.path.endswith("/skills/resolve"):
            return httpx.Response(200, json={"meta_text": "Review the change."})
        return _runner_response(request)

    monkeypatch.setattr(WSTunnelTransport, "handle_async_request", answer)
    monkeypatch.setattr(
        "omnigent.server.routes.sessions._ensure_runner_relay_ready", AsyncMock(return_value=None)
    )
    headers = {"X-Forwarded-Email": _OWNER}
    content = [{"type": "input_text", "text": "hello"}]
    data = {
        "message": {"role": "user", "content": content},
        "slash_command": {"kind": "skill", "name": "review", "arguments": ""},
        "compact": {},
    }[sent]
    sending = asyncio.create_task(
        auth_client.post(
            f"/v1/sessions/{session_id}/events", json={"type": sent, "data": data}, headers=headers
        )
    )
    await asyncio.wait_for(arriving.wait(), budget(10.0))

    switched = await auth_client.post(
        f"/v1/sessions/{session_id}/provider", json={"provider": "max2"}, headers=headers
    )
    assert switched.status_code == 200, switched.text
    await asyncio.sleep(0.6)
    assert host.stopped == []

    taken.set()
    accepted = await sending
    assert accepted.status_code < 300, accepted.text
    await asyncio.sleep(0.6)
    assert host.stopped == []
    _session_status_cache[session_id] = "idle"
    routes_provider.note_session_status("idle")
    await poll_until_async(lambda: host.stopped, timeout_s=budget(20.0), interval_s=0.05)
    assert set(host.stopped) == {_RUNNER_ID}


class _Tree:
    """An idle parent and two working sub-agents on a live runner launched on ``max1``."""

    def __init__(self, client: httpx.AsyncClient, db_uri: str, parent: str) -> None:
        self._client = client
        self.store = SqlAlchemyConversationStore(db_uri)
        self.parent = parent
        self.quick = _add_child(db_uri, parent, title="researcher:quick")
        self.slow = _add_child(db_uri, parent, title="researcher:slow")
        self.runner_got: list[tuple[str, str]] = []
        self.set_status(parent="idle", quick="running", slow="running")

    def set_status(self, **statuses: str) -> None:
        """Set what the runner last reported for ``parent``, ``quick`` or ``slow``."""
        for name, status in statuses.items():
            _session_status_cache[getattr(self, name)] = status

    async def answer(self, _transport: object, request: httpx.Request) -> httpx.Response:
        """Record what the runner is sent and accept it."""
        if request.method == "POST" and request.url.path.endswith("/events"):
            event = json.loads(await request.aread())
            self.runner_got.append((request.url.path.split("/")[3], event["type"]))
        return _runner_response(request)

    async def post(
        self, session_id: str, event: dict[str, Any] | None = None, *, from_runner: bool = False
    ) -> httpx.Response:
        """Post *event*, by default a message, as Alice or with the runner's own authority."""
        text = [{"type": "input_text", "text": "hello"}]
        message = {"type": "message", "data": {"role": "user", "content": text}}
        token = {RUNNER_TUNNEL_TOKEN_HEADER: _RUNNER_TOKEN} if from_runner else {}
        return await self._client.post(
            f"/v1/sessions/{session_id}/events",
            json=event or message,
            headers={"X-Forwarded-Email": _OWNER, **token},
        )

    async def switch(self, provider: str | None) -> dict[str, str | None]:
        response = await self._client.post(
            f"/v1/sessions/{self.parent}/provider",
            json={"provider": provider},
            headers={"X-Forwarded-Email": _OWNER},
        )
        assert response.status_code == 200, response.text
        return response.json()


@pytest_asyncio.fixture
async def tree(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,
    monkeypatch: pytest.MonkeyPatch,
) -> _Tree:
    monkeypatch.setattr(
        "omnigent.server.routes.sessions._ensure_runner_relay_ready", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(routes_provider, "_pending_switches", {})
    parent = await _session(
        auth_app, auth_client, db_uri, provider="max1", launched_on="max1", harness="claude-sdk"
    )
    tree = _Tree(auth_client, db_uri, parent)
    monkeypatch.setattr(
        WSTunnelTransport, "handle_async_request", lambda self, request: tree.answer(self, request)
    )
    return tree


async def test_the_tree_goes_on_while_a_person_waits_for_the_switch(tree: _Tree) -> None:
    """A quick sub-agent wakes its idle parent at once; a person's message is refused."""
    assert (await tree.switch("max2"))["applied"] == "after_turn"
    tree.set_status(quick="idle")

    refused = await tree.post(tree.parent)
    assert refused.status_code == 409, refused.text
    assert "'max2' until 'researcher:slow' is done" in refused.json()["error"]["message"]
    assert tree.runner_got == []

    woken = await tree.post(tree.parent, from_runner=True)
    assert woken.status_code == 202, woken.text

    # The parent, in its turn now, gives the idle sub-agent more work. A person may not.
    tree.set_status(parent="running")
    assert (await tree.post(tree.quick)).status_code == 409
    more = await tree.post(tree.quick, from_runner=True)
    assert more.status_code == 202, more.text
    # A person may steer the turn that is running.
    assert (await tree.post(tree.parent)).status_code == 202
    to_parent, to_quick = (tree.parent, "message"), (tree.quick, "message")
    assert tree.runner_got == [to_parent, to_quick, to_parent]


async def test_a_parent_waiting_for_its_sub_agent_is_not_in_a_turn(tree: _Tree) -> None:
    """Its next message would start a turn on the account it is leaving."""
    tree.set_status(parent="waiting")
    assert (await tree.switch("max2"))["applied"] == "after_turn"

    skill = {"type": "slash_command", "data": {"kind": "skill", "name": "x", "arguments": ""}}
    for event in (None, skill, {"type": "compact", "data": {}}):
        refused = await tree.post(tree.parent, event)
        assert refused.status_code == 409, refused.text
        assert "Waiting to switch to account 'max2'" in refused.json()["error"]["message"]
    assert tree.runner_got == []

    # Answering what the work in progress asks is part of that work.
    approval = {"type": "approval", "data": {"elicitation_id": "e1", "action": "accept"}}
    answered = await tree.post(tree.parent, approval)
    assert answered.status_code == 202, answered.text
    assert tree.runner_got == [(tree.parent, "approval")]

    # The runner never left `max1`, so picking the default again lifts the wait.
    assert await tree.switch(None) == {
        "provider_override": "max1",
        "applied": "now",
        "stops_background_tasks": 0,
    }
    assert (await tree.post(tree.parent)).status_code == 202


async def test_a_sub_agent_moved_to_the_switching_runner_waits_too(tree: _Tree) -> None:
    """Its row names an earlier runner, so only its repaired binding shows the switch."""
    tree.store.replace_runner_id(tree.quick, "runner-gone")
    tree.set_status(quick="idle")
    assert (await tree.switch("max2"))["applied"] == "after_turn"

    refused = await tree.post(tree.quick)

    assert refused.status_code == 409, refused.text
    moved = tree.store.get_conversation(tree.quick)
    assert moved is not None and moved.runner_id == _RUNNER_ID
    assert tree.runner_got == []
    assert (await tree.post(tree.quick, from_runner=True)).status_code == 202


@pytest.mark.parametrize("trigger", ["runner-reconnect", "scheduled-or-wake"])
async def test_a_waiting_switch_applies_without_a_message(
    auth_app: FastAPI, auth_client: httpx.AsyncClient, db_uri: str, host: _Host, trigger: str
) -> None:
    """After a server restart only the runner's report shows that a switch was waiting."""
    reconnects = trigger == "runner-reconnect"
    session_id = await _session(
        auth_app, auth_client, db_uri, provider="max2", launched_on=None if reconnects else "max1"
    )
    store = SqlAlchemyConversationStore(db_uri)
    tunnel = wake = None
    if reconnects:
        store.replace_runner_id(session_id, _RUNNER_ID)
        tunnel = await _connect_route(
            auth_app,
            f"/v1/runners/{_RUNNER_ID}/tunnel",
            headers=[(b"x-forwarded-email", _OWNER.encode())],
        )
        registry = auth_app.state.tunnel_registry
        await _send_hello(tunnel, registry, runner_id=_RUNNER_ID, session_provider="max1")
    else:
        conv = store.get_conversation(session_id)
        assert conv is not None
        wake = asyncio.create_task(
            ensure_runner_connected(
                session_id=session_id,
                conv=conv,
                app_state=auth_app.state,
                conversation_store=store,
                runner_router=auth_app.state.runner_router,
                unattended=True,
            )
        )
    try:
        launch = await asyncio.wait_for(host.launches.get(), budget(20.0))
    finally:
        if tunnel is not None:
            tunnel.stop(exceptions=False)
            await asyncio.gather(tunnel.future, return_exceptions=True)
        if wake is not None:
            wake.cancel()
            await asyncio.gather(wake, return_exceptions=True)
    assert set(host.stopped) == {_RUNNER_ID}
    assert (launch.session_id, launch.provider) == (session_id, "max2")


@pytest.mark.parametrize(
    "body,expected",
    [
        ({}, "renamed"),
        ({"provider_override": "max2"}, "max2"),
        ({"provider_override": None}, None),
    ],
    ids=["inherits", "chosen", "host-default"],
)
async def test_a_fork_can_leave_an_account_that_is_gone(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    body: dict[str, str | None],
    expected: str | None,
) -> None:
    """Renaming an account in the host's config must not strand its sessions."""
    session_id = await _session(auth_app, auth_client, db_uri, provider="renamed")

    fork = await auth_client.post(
        f"/v1/sessions/{session_id}/fork", json=body, headers={"X-Forwarded-Email": _OWNER}
    )

    assert fork.status_code == 201, fork.text
    assert fork.json()["provider_override"] == expected
    saved = SqlAlchemyConversationStore(db_uri).get_conversation(fork.json()["id"])
    assert saved is not None and saved.provider_override == expected


@pytest.mark.parametrize(
    "body,message",
    [
        ({"provider_override": "no spaces"}, "invalid provider_override"),
        ({"provider_override": "max2", "side_chat": True}, "runs on its session's provider"),
        (
            {"provider_override": "max2", "host_type": "managed"},
            "requires a session bound to a connected host",
        ),
    ],
)
async def test_a_fork_refuses_an_account_it_cannot_use(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    body: dict[str, str | bool],
    message: str,
) -> None:
    session_id = await _session(auth_app, auth_client, db_uri)

    fork = await auth_client.post(
        f"/v1/sessions/{session_id}/fork", json=body, headers={"X-Forwarded-Email": _OWNER}
    )

    assert fork.status_code == 400, fork.text
    assert message in fork.json()["error"]["message"]

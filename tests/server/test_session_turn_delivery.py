"""Server-written turns on sessions without a managed host: saved once, delivered in order,
with the session access projects confer."""

from __future__ import annotations

import asyncio
import functools
import json
import linecache
import sys
import threading
import time
import traceback
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from starlette.datastructures import Headers

from omnigent.db.account_authority import account_authority_scope, current_account_user
from omnigent.db.db_models import current_workspace_id, workspace_scope
from omnigent.entities import Conversation, MessageData, NewConversationItem
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.factory.project_settings import SqlAlchemyFactorySettingsStore
from omnigent.host.frames import HostHelloFrame
from omnigent.server.accounts_store import SqlAlchemyAccountStore
from omnigent.server.auth import LEVEL_EDIT, LEVEL_OWNER, LEVEL_READ
from omnigent.server.feature_flags import Feature, FeatureFlags
from omnigent.server.host_registry import HostRegistry
from omnigent.server.managed_hosts import unattended_relaunch_backoff_s
from omnigent.server.permissions import project_session_levels
from omnigent.server.schemas import SessionEventInput
from omnigent.server.startup_inputs import (
    STARTUP_LABEL,
    ManagedStartupInputs,
    StartupInputContext,
    _runner_wake_backoff_s,
    deliver_turn,
    deliver_turn_result,
)
from omnigent.stores.conversation_store import PENDING_INPUT_RESPONSE_ID
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.host_store import HostStore
from omnigent.stores.permission_store.sqlalchemy_store import SqlAlchemyPermissionStore
from tests._helpers.polling import poll_until_async
from tests._helpers.statements import recorded_statements
from tests.budgets import budget
from tests.server.helpers import create_test_agent, install_recording_runner
from tests.server.integration.test_sessions_web_send_stable_id import _stub_runner
from tests.server.test_factory_lifecycle import client_for as client_for

RUNNER = "runner-1"
DELIVERY_TIMEOUT_S = 25


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [0, 2, 402, 1002])
async def test_idle_factory_drain_bounds_workspace_reads(
    db_uri: str, client_for: Any, count: int
) -> None:
    """Guard empty, off, tenant, batch and memory budgets that happy-path delivery misses."""
    app, _client = client_for("factory")
    inputs = app.state.session_inputs
    app.state.tunnel_registry = {RUNNER: object()}
    inputs.start_factory_idle_drain(app)
    store = SqlAlchemyConversationStore(db_uri)
    session = store.create_conversation(agent_id=uuid.uuid4().hex, runner_id=RUNNER)
    try:
        for index in range(count):
            with workspace_scope(index % 2):
                inputs.remember_factory_idle(app, replace(session, id=f"{index + 1:032x}"))
        assert len(inputs._factory_idle) == min(count, 1000)
        if count > 1000:
            assert (0, f"{1:032x}") not in inputs._factory_idle
            assert next(reversed(inputs._factory_idle)) == (1, f"{count:032x}")
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            await inputs.drain_factory_idle_once(app)
        reads = [statement for statement in statements if not statement.startswith("PRAGMA")]
        assert len(reads) == (0 if not count else 2 * ((min(count, 1000) // 2 + 199) // 200))
        app.state.feature_flags = FeatureFlags()
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            await inputs.drain_factory_idle_once(app)
            inputs.remember_factory_idle(app, session)
        assert statements == [] and not inputs._factory_idle
        await asyncio.sleep(0)
        assert inputs._factory_idle_task is None
        saved = store.append(
            session.id,
            [
                NewConversationItem(
                    type="message",
                    response_id=PENDING_INPUT_RESPONSE_ID,
                    status="in_progress",
                    data=MessageData(
                        role="user", content=[{"type": "input_text", "text": "Saved"}]
                    ),
                )
            ],
        )
        assert store.sessions_with_pending_inputs([session.id]) == [session.id]
        with workspace_scope(1):
            assert store.sessions_with_pending_inputs([session.id]) == []
        assert store.transition_pending_input(
            session.id, saved[0].id, expected="in_progress", status="incomplete"
        )
        assert store.sessions_with_pending_inputs([session.id]) == [session.id]
        assert store.transition_pending_input(
            session.id, saved[0].id, expected="incomplete", status="failed"
        )
        app.state.feature_flags = FeatureFlags(frozenset({Feature.FACTORY}))
        inputs.remember_factory_idle(app, session)
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            await inputs.drain_factory_idle_once(app)
            await inputs.drain_factory_idle_once(app)
        reads = [statement for statement in statements if not statement.startswith("PRAGMA")]
        assert len(reads) == 2 and all(statement.startswith("SELECT") for statement in reads)
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
@pytest.mark.parametrize(("busy", "rotate_owner"), [(False, False), (True, False), (False, True)])
async def test_idle_factory_remote_turn_uses_the_real_saved_input_path_once(
    db_uri: str,
    client_for: Any,
    monkeypatch: pytest.MonkeyPatch,
    busy: bool,
    rotate_owner: bool,
) -> None:
    """Guard remote saves with recovery flags off, live enable and overlapping pod drains."""
    from omnigent.server.routes._sessions.helpers import _publish_status

    app, client = client_for("")
    elsewhere, _other_client = client_for("factory", host_sharded=True)
    store = SqlAlchemyConversationStore(db_uri)
    host_id = uuid.uuid4().hex
    hosts = HostStore(db_uri)
    hosts.upsert_on_connect(host_id, "User host", "owner@example.com")
    elsewhere.state.host_store = hosts
    agent = await create_test_agent(client)
    project = (await client.post("/v1/projects", json={"name": "Board"})).json()["id"]
    SqlAlchemyFactorySettingsStore(db_uri).update(
        project, actor_user_id=None, changes={"enabled": True}
    )
    session = store.create_conversation(
        agent_id=agent["id"],
        runner_id=RUNNER,
        host_id=host_id,
        workspace="/workspace",
        project_id=project,
    )
    app.state.tunnel_registry = {RUNNER: object()}
    # A connected runner stamps its liveness, which lets another replica save its turn.
    store.touch_runner_liveness([RUNNER], int(time.time()))
    inputs = app.state.session_inputs
    inputs.start_factory_idle_drain(app)
    sent: list[dict[str, Any]] = []
    actors: list[str | None] = []

    class Heartbeats(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield b'data: {"type": "session.heartbeat"}\n\n'
            await asyncio.Future()

    async def answer(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, stream=Heartbeats())
        sent.append(json.loads(request.content))
        actors.append(current_account_user())
        return httpx.Response(202, json={"queued": True})

    runner = install_recording_runner(monkeypatch, answer)
    competing = ManagedStartupInputs(store, HostRegistry())
    competing.dispatch = inputs.dispatch
    try:
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            inputs.remember_factory_idle(app, session)
            await inputs.drain_factory_idle_once(app)
        assert statements == [] and inputs._factory_idle_task is None
        app.state.feature_flags = FeatureFlags(frozenset({Feature.FACTORY}))
        _publish_status(session.id, "running", persist_live_status=False)
        if rotate_owner:
            accounts = SqlAlchemyAccountStore(db_uri)
            alice = accounts.create_user_with_password("alice", "test-password-hash")
            bob = accounts.create_user_with_password("bob", "test-password-hash")
            first = store.create_conversation(
                agent_id=agent["id"], runner_id=RUNNER, project_id=project
            )
            permissions = SqlAlchemyPermissionStore(db_uri)
            permissions.grant("alice", first.id, LEVEL_OWNER)
            permissions.grant("bob", session.id, LEVEL_OWNER)
            with account_authority_scope("alice", alice.account_generation):
                await asyncio.to_thread(app.state.factory.turn_end, first, "alice", "completed")
            await poll_until_async(
                lambda: bool(inputs._factory_idle), timeout_s=DELIVERY_TIMEOUT_S
            )
            assert (
                accounts.update_password(
                    "alice", "replacement-password-hash", revoke_sessions=True
                )
                != alice.account_generation
            )
            with account_authority_scope("bob", bob.account_generation):
                await asyncio.to_thread(app.state.factory.turn_end, session, "bob", "completed")
        else:
            await asyncio.to_thread(app.state.factory.turn_end, session, None, "completed")
        await poll_until_async(
            lambda: (current_workspace_id(), session.id) in inputs._factory_idle,
            timeout_s=DELIVERY_TIMEOUT_S,
        )
        await poll_until_async(lambda: bool(inputs._factory_idle), timeout_s=DELIVERY_TIMEOUT_S)
        assert inputs._factory_idle_task is not None
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            await inputs.drain_factory_idle_once(app)
        assert inputs._factory_idle
        if not rotate_owner:
            assert statements == []
        _publish_status(session.id, "idle", persist_live_status=False)
        if busy:
            _publish_status(session.id, "running", persist_live_status=False)
            await asyncio.sleep(0)
        assert (
            await deliver_turn_result(
                elsewhere,
                elsewhere.state.session_inputs,
                session,
                "Ticket update",
                user_id="bob" if rotate_owner else None,
                stable_id="9" * 32,
                automatic="ticket_update",
            )
            == "saved"
        )
        assert len(store.list_pending_inputs(session.id)) == 1 and not sent
        if busy:
            with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
                await inputs.drain_factory_idle_once(app)
            assert statements == [] and not sent
            _publish_status(session.id, "idle", persist_live_status=False)
            await asyncio.to_thread(app.state.factory.turn_end, session, None, "completed")
            await poll_until_async(
                lambda: bool(inputs._factory_idle), timeout_s=DELIVERY_TIMEOUT_S
            )
        if rotate_owner:
            await poll_until_async(lambda: bool(sent), timeout_s=DELIVERY_TIMEOUT_S)
        else:
            await asyncio.gather(
                inputs.drain_factory_idle_once(app), competing.deliver_pending(app, session.id)
            )
        await _settled(inputs, session.id)
        await _settled(competing, session.id)
        await inputs.drain_factory_idle_once(app)
        assert len([event for event in sent if event.get("type") == "message"]) == 1
        if rotate_owner:
            assert actors == [None]
        assert store.list_pending_inputs(session.id) == []
    finally:
        await inputs.shutdown()
        await competing.shutdown()
        await runner.client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["running", "archived", "disconnected"])
async def test_idle_factory_membership_tracks_session_lifecycle(
    db_uri: str, client_for: Any, action: str
) -> None:
    """Guard stale idle membership that would keep polling after a session leaves."""
    from omnigent.server.routes._sessions.helpers import _publish_status

    app, client = client_for("factory")
    store = SqlAlchemyConversationStore(db_uri)
    agent = await create_test_agent(client)
    session = store.create_conversation(agent_id=agent["id"], runner_id=RUNNER)
    app.state.tunnel_registry = {RUNNER: object()}
    inputs = app.state.session_inputs
    inputs.start_factory_idle_drain(app)
    inputs.remember_factory_idle(app, session)
    assert (current_workspace_id(), session.id) in inputs._factory_idle
    try:
        if action == "running":
            _publish_status(session.id, "running", persist_live_status=False)
        elif action == "archived":
            response = await client.patch(f"/v1/sessions/{session.id}", json={"archived": True})
            assert response.status_code == 200, response.text
        else:
            app.state.tunnel_registry.clear()
        await asyncio.sleep(0)
        with recorded_statements(engines=[store._engine, store._conv_engine]) as statements:
            await inputs.drain_factory_idle_once(app)
        assert statements == [] and not inputs._factory_idle
    finally:
        await inputs.shutdown()


@contextmanager
def _input_wait(
    inputs: ManagedStartupInputs, session_id: str, sent: Sequence[str] = ()
) -> Iterator[None]:
    try:
        yield
    except (AssertionError, TimeoutError) as error:
        details = [f"failure_monotonic={time.monotonic():.6f}"]
        try:
            trace = error.__traceback__
            while trace is not None:
                if trace.tb_frame.f_code is poll_until_async.__code__:
                    timing = trace.tb_frame.f_locals
                    started = timing["deadline"] - timing["timeout_s"]
                    details.append(f"wait_started_monotonic={started:.6f}")
                trace = trace.tb_next
            state = {
                name: list(getattr(inputs, name))
                for name in ("_drains", "_deliveries", "_receipt_watches", "_runner_workers")
            }
            details.extend([f"{state=}", f"{sent=}"])
            # Show what each remaining drain is awaiting when a delivery assertion fails.
            for task, _wake in inputs._drains.values():
                awaiting: list[Any] = [task]
                seen: set[int] = set()
                frames_seen: set[int] = set()
                while awaiting and len(frames_seen) < 20:
                    current = awaiting.pop()
                    if current is None or id(current) in seen:
                        continue
                    seen.add(id(current))
                    if isinstance(current, asyncio.Task):
                        details.append(f"Drain task: {current!r}")
                        frames = current.get_stack(limit=20 - len(frames_seen))
                        awaiting.extend(
                            [getattr(current, "_fut_waiter", None), current.get_coro()]
                        )
                    else:
                        frame = getattr(current, "cr_frame", None) or getattr(
                            current, "gi_frame", None
                        )
                        frames = [frame] if frame is not None else []
                        awaiting.append(
                            getattr(current, "cr_await", None)
                            or getattr(current, "gi_yieldfrom", None)
                        )
                    for frame in frames:
                        if id(frame) in frames_seen:
                            continue
                        frames_seen.add(id(frame))
                        if frame.f_code.co_name == "_drain":
                            statement = linecache.getline(
                                frame.f_code.co_filename, frame.f_lineno
                            ).strip()
                            details.append(
                                f"Drain backoff={frame.f_locals.get('delay')!r}; "
                                f"current_statement={statement}"
                            )
                        details.extend(traceback.format_stack(frame, limit=1))
            pending = [
                (item.status, item.id)
                for item in inputs.conversations.list_pending_inputs(session_id)
            ]
            failed_stable_ids = [item_id for status, item_id in pending if status == "failed"]
            details.extend([f"{pending=}", f"{failed_stable_ids=}"])
            names = {thread.ident: thread.name for thread in threading.enumerate()}
            for ident, frame in sys._current_frames().items():
                details.append(f"Thread {ident} ({names.get(ident, 'unknown')}):")
                details.extend(traceback.format_stack(frame))
        except Exception as capture_error:
            details.append(
                f"State capture failed: {type(capture_error).__name__}: {capture_error}"
            )
        raise AssertionError(f"{type(error).__name__}: {error}\n" + "\n".join(details)) from error


async def _settled(
    inputs: ManagedStartupInputs, session_id: str, sent: Sequence[str] = ()
) -> None:
    with _input_wait(inputs, session_id, sent):
        # A stopped drain may need its five-second receipt check before it exits.
        await poll_until_async(lambda: not inputs._drains, timeout_s=DELIVERY_TIMEOUT_S)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "recovery",
    ["reconnect", "restart", "restart-no-receipt", "stop-restart-no-receipt"],
)
@pytest.mark.parametrize("host_id", [None, "e" * 32], ids=["no-host", "reconnecting-host"])
async def test_a_turn_is_saved_once_and_delivered_in_order_where_its_runner_is(
    db_uri: str,
    host_id: str | None,
    recovery: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stopped = recovery.startswith("stop")
    managed_recovery = stopped and host_id is not None
    conversations = SqlAlchemyConversationStore(db_uri)
    session = conversations.create_conversation(
        agent_id=uuid.uuid4().hex,
        runner_id=RUNNER,
        host_id=host_id,
        workspace="/workspace" if host_id else None,
    )
    inputs = ManagedStartupInputs(conversations, HostRegistry())
    sent: list[str] = []

    async def dispatch(
        context: StartupInputContext, session_id: str, event: SessionEventInput
    ) -> dict[str, bool | str]:
        assert await context.claim(conversations, session_id)
        sent.append(event.data["content"][0]["text"])
        return {"queued": True}

    inputs.dispatch = dispatch
    elsewhere = SimpleNamespace(state=SimpleNamespace(tunnel_registry={}))
    here = SimpleNamespace(
        state=SimpleNamespace(
            tunnel_registry={RUNNER: object()},
            feature_flags=FeatureFlags(frozenset({Feature.SAVED_MESSAGE_DELIVERY})),
        )
    )
    first, second = "a" * 32, "b" * 32
    # A server without the session's runner saves nothing.
    assert (
        await deliver_turn(elsewhere, inputs, session, "One", user_id=None, stable_id=first)
        is None
    )
    assert conversations.list_pending_inputs(session.id) == []
    try:
        if recovery == "reconnect":
            hosts = HostStore(db_uri)
            elsewhere.state.host_store = hosts
            elsewhere.state.host_sharded = True
            elsewhere.state.feature_flags = FeatureFlags(frozenset({Feature.FACTORY}))
            # Nothing live still leaves the turn with its caller.
            assert (
                await deliver_turn(
                    elsewhere, inputs, session, "Remote", user_id=None, stable_id="9" * 32
                )
                is None
            )
            if host_id is not None:
                hosts.upsert_on_connect(host_id, "Remote host", "owner@example.com")
                # Its replica recovers saved inputs only through the session's live runner.
                assert (
                    await deliver_turn(
                        elsewhere, inputs, session, "Remote", user_id=None, stable_id="9" * 32
                    )
                    is None
                )
            conversations.touch_runner_liveness([RUNNER], int(time.time()))
            elsewhere.state.host_sharded = False
            with recorded_statements(db_uri) as single_server_statements:
                assert (
                    await deliver_turn(
                        elsewhere, inputs, session, "Remote", user_id=None, stable_id="9" * 32
                    )
                    is None
                )
            assert not any(
                "runner_last_seen" in sql or "hosts" in sql for sql in single_server_statements
            )
            elsewhere.state.host_sharded = True
            elsewhere.state.feature_flags = FeatureFlags()
            with recorded_statements(db_uri) as off_statements:
                assert (
                    await deliver_turn(
                        elsewhere, inputs, session, "Remote", user_id=None, stable_id="9" * 32
                    )
                    is None
                )
            # Flag off keeps the existing saved-input lookup, without liveness reads.
            assert not any("runner_last_seen" in sql or "hosts" in sql for sql in off_statements)
            assert conversations.get_item(session.id, "9" * 32) is None
            elsewhere.state.feature_flags = FeatureFlags(frozenset({Feature.FACTORY}))
            for _ in range(2):
                assert await deliver_turn(
                    elsewhere,
                    inputs,
                    session,
                    "Remote",
                    user_id=None,
                    stable_id="9" * 32,
                    automatic="ticket_update",
                )
            [saved] = conversations.list_pending_inputs(session.id)
            assert saved.id == "9" * 32
            assert saved.data.startup_options.automatic == "ticket_update"
            # A different service instance on the tunnel owner recovers the saved input.
            receiver = ManagedStartupInputs(conversations, HostRegistry())
            receiver.dispatch = dispatch
            try:
                receiver.runner_changed(here, RUNNER)
                await poll_until_async(lambda: sent == ["Remote"], timeout_s=DELIVERY_TIMEOUT_S)
                await _settled(receiver, session.id, sent)
                assert conversations.list_pending_inputs(session.id) == []
            finally:
                await receiver.shutdown()
            sent.clear()
        for text, stable_id in (("One", first), ("One, retried", first), ("Two", second)):
            assert await deliver_turn(
                here, inputs, session, text, user_id=None, stable_id=stable_id
            )
        await _settled(inputs, session.id, sent)
        assert await deliver_turn(elsewhere, inputs, session, "One", user_id=None, stable_id=first)
        entered = asyncio.Event()

        async def wait_before_submission(*_: Any) -> dict[str, bool | str]:
            entered.set()
            await asyncio.Future()
            return {"queued": True}

        inputs.dispatch = wait_before_submission
        assert await deliver_turn(
            here, inputs, session, "Cancelled", user_id=None, stable_id="e" * 32
        )
        await asyncio.wait_for(entered.wait(), timeout=5)
        await inputs.cancel(session.id)
        inputs.dispatch = dispatch
        assert await deliver_turn(
            here, inputs, session, "After Stop", user_id=None, stable_id="f" * 32
        )
        await _settled(inputs, session.id, sent)
        submitted = asyncio.Event()

        async def delay_receipt(context, session_id, event):
            await dispatch(context, session_id, event)
            if event.data["content"][0]["text"] == "Submitted":
                # Stop commits while the runner's acknowledgement is still in flight.
                conversations.set_labels(session_id, {STARTUP_LABEL: "cancelled"})
            submitted.set()
            return {"pending_id": "delayed"}

        inputs.dispatch = delay_receipt
        delayed_id = "1" * 32
        assert await deliver_turn(
            here, inputs, session, "Submitted", user_id=None, stable_id=delayed_id
        )
        await asyncio.wait_for(submitted.wait(), timeout=5)
        with _input_wait(inputs, session.id, sent):
            await poll_until_async(lambda: not inputs._deliveries, timeout_s=DELIVERY_TIMEOUT_S)
        assert conversations.get_labels(session.id, (STARTUP_LABEL,)) == {
            STARTUP_LABEL: "cancelled"
        }
        await inputs.cancel(session.id)
        inputs.dispatch = dispatch
        assert await deliver_turn(
            here, inputs, session, "After receipt", user_id=None, stable_id="2" * 32
        )
        queued, failed = await inputs.snapshot(session.id)
        assert len(queued) == 1 and queued[0]["content"][0]["text"] == "After receipt"
        assert failed == []
        assert sent[-1] == "Submitted"
        conversations.append(
            session.id,
            [
                NewConversationItem(
                    type="message",
                    response_id="received",
                    stable_id=delayed_id,
                    replaces_pending_id=delayed_id,
                    data=MessageData(
                        role="user", content=[{"type": "input_text", "text": "Submitted"}]
                    ),
                )
            ],
        )
        await _settled(inputs, session.id, sent)
        submitted.clear()
        inputs.dispatch = delay_receipt
        assert await deliver_turn(
            here, inputs, session, "Before disconnect", user_id=None, stable_id="3" * 32
        )
        await asyncio.wait_for(submitted.wait(), timeout=5)
        if stopped:
            await inputs.cancel(session.id)
        assert await deliver_turn(
            here, inputs, session, "After reconnect", user_id=None, stable_id="4" * 32
        )
        here.state.tunnel_registry.pop(RUNNER)
        await _settled(inputs, session.id, sent)
        if "restart" in recovery:
            await inputs.shutdown()
            inputs = ManagedStartupInputs(conversations, HostRegistry())
        expire_receipt = asyncio.Event()
        if recovery.endswith("no-receipt"):
            expire = inputs._expire_unconfirmed

            async def expire_after_signal(session_id: str, item_id: str, pending_id: str) -> None:
                await expire_receipt.wait()
                await expire(session_id, item_id, pending_id)

            monkeypatch.setattr(inputs, "_expire_unconfirmed", expire_after_signal)
            monkeypatch.setattr("omnigent.server.startup_inputs._RECEIPT_TIMEOUT_S", 0)
        inputs.dispatch = dispatch
        # A replica without the runner cannot resume either accepted turn.
        inputs.runner_changed(here, RUNNER)
        assert not inputs._runner_workers
        here.state.tunnel_registry[RUNNER] = object()
        if managed_recovery:
            await inputs._recover_session(here, session.id, SimpleNamespace(host_id=host_id))
        else:
            inputs.runner_changed(here, RUNNER)
            with _input_wait(inputs, session.id, sent):
                await poll_until_async(lambda: bool(inputs._drains), timeout_s=DELIVERY_TIMEOUT_S)
        assert sent[-1] == "Before disconnect"
        if recovery.endswith("no-receipt"):
            with _input_wait(inputs, session.id, sent):
                await poll_until_async(
                    lambda: bool(inputs._receipt_watches), timeout_s=DELIVERY_TIMEOUT_S
                )
            if not managed_recovery:
                inputs.runner_changed(here, RUNNER)
            inputs._watch_receipt(session.id, "3" * 32)
            assert len(inputs._receipt_watches) == 1
            expire_receipt.set()
        else:
            conversations.append(
                session.id,
                [
                    NewConversationItem(
                        type="message",
                        response_id="received-again",
                        stable_id="3" * 32,
                        replaces_pending_id="3" * 32,
                        data=MessageData(
                            role="user",
                            content=[{"type": "input_text", "text": "Before disconnect"}],
                        ),
                    )
                ],
            )
        if managed_recovery:
            with _input_wait(inputs, session.id, sent):
                async with asyncio.timeout(5):
                    while sent[-1] != "After reconnect":
                        await inputs._recover_session(
                            here, session.id, SimpleNamespace(host_id=host_id)
                        )
                        await asyncio.sleep(0.01)
        else:
            with _input_wait(inputs, session.id, sent):
                await poll_until_async(
                    lambda: sent[-1] == "After reconnect", timeout_s=DELIVERY_TIMEOUT_S
                )
        with _input_wait(inputs, session.id, sent):
            await poll_until_async(lambda: not inputs._deliveries, timeout_s=DELIVERY_TIMEOUT_S)
        await _settled(inputs, session.id, sent)
        with _input_wait(inputs, session.id, sent):
            assert sent == [
                "One",
                "Two",
                "After Stop",
                "Submitted",
                "After receipt",
                "Before disconnect",
                "After reconnect",
            ]
            pending = conversations.list_pending_inputs(session.id)
            assert [(item.id, item.status) for item in pending] == (
                [("3" * 32, "failed")] if recovery == "restart-no-receipt" else []
            )
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["shutdown", "enqueue"])
async def test_a_drain_keeps_ownership_and_wakes_during_its_final_read(
    db_uri: str, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    """Guard shutdown and late saves while a completed database read is waiting to resume."""
    conversations = SqlAlchemyConversationStore(db_uri)
    session = conversations.create_conversation(agent_id=uuid.uuid4().hex, runner_id=RUNNER)
    inputs = ManagedStartupInputs(conversations, HostRegistry())
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry={RUNNER: object()}))
    loop = asyncio.get_running_loop()
    read_ready, release_read = asyncio.Event(), threading.Event()
    list_pending = conversations.list_pending_inputs
    reads = 0
    sent: list[str] = []

    def pause_final_read(session_id: str):
        nonlocal reads
        items = list_pending(session_id)
        reads += 1
        if reads == 2:
            loop.call_soon_threadsafe(read_ready.set)
            assert release_read.wait(budget(10)), "The final read was not released"
        return items

    async def dispatch(context: StartupInputContext, session_id: str, event: SessionEventInput):
        assert await context.claim(conversations, session_id)
        sent.append(event.data["content"][0]["text"])
        return {"queued": True}

    monkeypatch.setattr(conversations, "list_pending_inputs", pause_final_read)
    inputs.dispatch = dispatch
    assert await inputs.deliver_pending(app, session.id)
    drain = next(iter(inputs._drains.values()))[0]
    drains = {drain}

    async def wait_for(awaitable: Awaitable[Any], description: str) -> Any:
        try:
            async with asyncio.timeout(budget(5)):
                return await awaitable
        except TimeoutError as error:
            raise AssertionError(f"Timed out waiting for {description}") from error

    try:
        await wait_for(read_ready.wait(), "the drain's final database read")
        if action == "shutdown":
            await wait_for(inputs.shutdown(), "shutdown to join the paused drain")
            assert drain.done()
        else:
            assert await deliver_turn(
                app, inputs, session, "Two", user_id=None, stable_id="b" * 32
            )
            drains.update(task for task, _wake in inputs._drains.values())
            release_read.set()
            await wait_for(asyncio.gather(*drains), "the late turn's drains to finish")
            assert sent == ["Two"]
            assert conversations.list_pending_inputs(session.id) == []
    finally:
        original_error = sys.exception()
        release_read.set()
        try:
            async with asyncio.timeout(budget(5)):
                await inputs.shutdown()
                await asyncio.gather(*drains, return_exceptions=True)
        except TimeoutError as error:
            message = "Timed out waiting for cleanup to stop the drain tasks"
            if original_error is None:
                raise AssertionError(message) from error
            original_error.add_note(message)


HOST = "e" * 32


def _recording_dispatch(
    conversations: SqlAlchemyConversationStore, sent: list[str]
) -> Callable[[StartupInputContext, str, SessionEventInput], Awaitable[dict[str, bool | str]]]:
    """Stands in for the message path, which starts a runner on the host first."""

    async def dispatch(
        context: StartupInputContext, session_id: str, event: SessionEventInput
    ) -> dict[str, bool | str]:
        assert await context.claim(conversations, session_id)
        sent.append(event.data["content"][0]["text"])
        return {"queued": True}

    return dispatch


def _connect_host(hosts: HostRegistry) -> None:
    hello = HostHelloFrame(version="test", frame_protocol_version=1, name="host", runners=[])
    hosts.register(HOST, AsyncMock(), hello, owner=None)


def _host_session(
    conversations: SqlAlchemyConversationStore, agent_id: str | None = None
) -> Conversation:
    return conversations.create_conversation(
        agent_id=agent_id or uuid.uuid4().hex,
        runner_id=RUNNER,
        host_id=HOST,
        workspace="/workspace",
    )


def _connected_host_inputs(
    db_uri: str,
) -> tuple[SqlAlchemyConversationStore, Conversation, ManagedStartupInputs, list[str]]:
    """A session on a regular host connected here, and inputs that record what they send."""
    conversations = SqlAlchemyConversationStore(db_uri)
    hosts = HostRegistry()
    _connect_host(hosts)
    inputs = ManagedStartupInputs(conversations, hosts)
    sent: list[str] = []
    inputs.dispatch = _recording_dispatch(conversations, sent)
    return conversations, _host_session(conversations), inputs, sent


class _RunnerStarts:
    """Stands in for starting a session's runner on its host; each start waits for *release*."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, tunnels: dict[str, object]) -> None:
        self.tunnels = tunnels
        self.calls = 0
        self.succeeds = True
        self.refusal: OmnigentError | None = None
        self.cancelled = False
        self.release = asyncio.Event()
        monkeypatch.setattr("omnigent.server.routes.sessions.ensure_runner_connected", self)

    async def __call__(self, *, conv: Any, unattended: bool, **_: Any) -> tuple[Any, Any]:
        assert unattended
        self.calls += 1
        try:
            await self.release.wait()
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        if self.refusal is not None:
            raise self.refusal
        if not self.succeeds:
            return None, conv
        self.tunnels[RUNNER] = object()
        return object(), conv


def _live_tasks(name: str) -> list[asyncio.Task[Any]]:
    return [task for task in asyncio.all_tasks() if task.get_name() == name and not task.done()]


@pytest.mark.asyncio
@pytest.mark.parametrize("start", ["succeeds", "fails-rebound", "fails-connected", "shutdown"])
async def test_a_turn_waits_for_the_runner_its_connected_host_starts(
    db_uri: str, start: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversations, session, inputs, sent = _connected_host_inputs(db_uri)
    # The runner shut down while idle, so no replica holds its tunnel.
    tunnels: dict[str, object] = {}
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry=tunnels))
    starts = _RunnerStarts(monkeypatch, tunnels)
    starts.succeeds = start == "succeeds"
    backoffs: list[tuple[int, bool]] = []

    def backoff(failures: int, *, persistent: bool) -> float:
        backoffs.append((failures, persistent))
        return 0.0 if failures == 1 else 3600.0

    monkeypatch.setattr("omnigent.server.startup_inputs._runner_wake_backoff_s", backoff)
    deliver = functools.partial(
        deliver_turn,
        app,
        inputs,
        conv=session,
        text="Update",
        user_id=None,
        stable_id="a" * 32,
        automatic="ticket_update",
    )
    name = f"runner-wake-{session.id}"
    try:
        # Its caller retries the turn while one runner starts.
        assert await deliver() is None
        assert await deliver() is None
        await poll_until_async(lambda: starts.calls == 1, timeout_s=5)
        assert len(_live_tasks(name)) == 1
        assert conversations.list_pending_inputs(session.id) == []
        if start == "shutdown":
            await inputs.shutdown()
            assert starts.cancelled
            return
        starts.release.set()
        await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
        if start.startswith("fails"):
            # Started again once its backoff passes, which grows with each failure and
            # is longer while the host refuses the launch until someone fixes it.
            starts.refusal = OmnigentError("No harness", code=ErrorCode.HARNESS_NOT_CONFIGURED)
            assert await deliver() is None
            await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
            assert await deliver() is None
            assert _live_tasks(name) == []
            assert (starts.calls, backoffs) == (2, [(1, False), (2, True)])
            assert conversations.list_pending_inputs(session.id) == []
            starts.refusal = None
            # A runner seen since then ends the backoff, and failures count from one again.
            if start == "fails-rebound":
                # As when a typed message launches a runner that later exits too.
                session = conversations.replace_runner_id(
                    session.id, "runner-2", expected_runner_id=RUNNER
                )
            else:
                tunnels[RUNNER] = object()
                inputs.runner_changed(app, RUNNER)
                await poll_until_async(lambda: not inputs._failed_runner_wakes, timeout_s=5)
                tunnels.pop(RUNNER)
            assert await deliver(conv=session) is None
            await poll_until_async(lambda: starts.calls == 3, timeout_s=5)
            await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
            assert backoffs[2:] == [(1, False)]
            return
        # The runner is up, so the next retry saves the turn and delivers it once.
        assert await deliver()
        assert await deliver()
        await _settled(inputs, session.id, sent)
        assert sent == ["Update"]
        assert starts.calls == 1
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
async def test_a_runner_that_connects_while_a_failed_wake_is_recorded_leaves_no_backoff(
    db_uri: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversations, session, inputs, _ = _connected_host_inputs(db_uri)
    tunnels: dict[str, object] = {}
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry=tunnels))
    starts = _RunnerStarts(monkeypatch, tunnels)
    starts.succeeds = False
    read = conversations.get_conversation
    reconnects: list[str] = []

    def read_while_the_runner_connects(conversation_id: str, *args: Any, **kwargs: Any) -> Any:
        if starts.release.is_set() and not reconnects:
            # The runner comes up on its own while the failed wake reads the binding.
            reconnects.append(conversation_id)
            tunnels[RUNNER] = object()
            inputs.runner_changed(app, RUNNER)
        return read(conversation_id, *args, **kwargs)

    monkeypatch.setattr(conversations, "get_conversation", read_while_the_runner_connects)
    name = f"runner-wake-{session.id}"
    try:
        assert (
            await deliver_turn(
                app,
                inputs,
                conv=session,
                text="Update",
                user_id=None,
                stable_id="b" * 32,
                automatic="ticket_update",
            )
            is None
        )
        await poll_until_async(lambda: starts.calls == 1, timeout_s=5)
        starts.release.set()
        await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
        assert reconnects == [session.id]
        assert inputs._failed_runner_wakes == {}
    finally:
        await inputs.shutdown()


def _stopped_sandbox(
    db_uri: str, provider: str = "modal"
) -> tuple[SqlAlchemyConversationStore, HostStore, Conversation]:
    """A session on a sandbox host whose sandbox stopped, so no replica holds its tunnel."""
    conversations = SqlAlchemyConversationStore(db_uri)
    host_store = HostStore(db_uri)
    host_store.register_managed_host(
        host_id=HOST,
        name="lead-sandbox",
        user_id="owner@example.com",
        token="sandbox-token",
        provider=provider,
        sandbox_id="sb-stopped",
        token_expires_at=2**31 - 1,
    )
    return conversations, host_store, _host_session(conversations)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("sharded", "row_live"),
    [(False, False), (False, True), (True, False)],
    ids=["one-replica", "one-replica-row-still-live", "host-sharded"],
)
async def test_a_turn_waits_for_the_wake_of_its_stopped_sandbox(
    db_uri: str, sharded: bool, row_live: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversations, host_store, session = _stopped_sandbox(db_uri)
    if row_live:
        # A lone server's own registry outranks a row that outlives its dropped tunnel.
        host_store.upsert_on_connect(HOST, "lead-sandbox", "owner@example.com")
    tunnels: dict[str, object] = {}
    app = SimpleNamespace(
        state=SimpleNamespace(
            tunnel_registry=tunnels,
            host_store=host_store,
            host_sharded=sharded,
            feature_flags=FeatureFlags(frozenset({Feature.FACTORY})),
            sandbox_config=object(),
        )
    )
    inputs = ManagedStartupInputs(conversations, HostRegistry())
    sent: list[str] = []
    inputs.dispatch = _recording_dispatch(conversations, sent)
    starts = _RunnerStarts(monkeypatch, tunnels)
    deliver = functools.partial(
        deliver_turn,
        app,
        inputs,
        conv=session,
        text="Update",
        user_id=None,
        stable_id="a" * 32,
        automatic="ticket_update",
    )
    name = f"runner-wake-{session.id}"
    try:
        # One wake resumes or relaunches the sandbox while the caller retries the turn.
        assert await deliver() is None
        assert await deliver() is None
        await poll_until_async(lambda: starts.calls == 1, timeout_s=5)
        assert len(_live_tasks(name)) == 1
        assert conversations.list_pending_inputs(session.id) == []
        starts.release.set()
        await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
        # Its runner is up, so the next retry saves the turn and delivers it once.
        assert await deliver()
        await _settled(inputs, session.id, sent)
        assert (sent, starts.calls) == (["Update"], 1)
        if sharded:
            # A sandbox live on another replica is that replica's to deliver to.
            tunnels.pop(RUNNER)
            host_store.upsert_on_connect(HOST, "lead-sandbox", "owner@example.com")
            assert await deliver(stable_id="b" * 32) is True
            assert starts.calls == 1
            assert [item.id for item in conversations.list_pending_inputs(session.id)] == [
                "b" * 32
            ]
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
async def test_a_sandbox_one_replica_woke_is_not_resumed_again_by_another(db_uri: str) -> None:
    from omnigent.runner.transports.ws_tunnel.registry import TunnelRegistry
    from omnigent.server.managed_hosts import (
        ManagedLaunchTracker,
        ManagedSandboxConfig,
        ManagedSandboxDeployment,
    )
    from tests.server.helpers import FakeSandboxLauncher

    class Resumable(FakeSandboxLauncher):
        provider = "islo"

    conversations, host_store, session = _stopped_sandbox(db_uri, provider="islo")

    def register(invocation: Any) -> None:
        # The woken host dials the replica that owns its key, here neither.
        host_store.upsert_on_connect(HOST, invocation.host_name, "owner@example.com")

    launcher = Resumable(on_host_start=register, can_resume=True)
    sandboxes = ManagedSandboxDeployment.single(
        ManagedSandboxConfig(
            server_url="https://sandbox.example.test",
            launcher_factory=lambda: launcher,
            token_ttl_s=3600,
            provider="islo",
        )
    )

    def replica() -> tuple[SimpleNamespace, ManagedStartupInputs]:
        hosts = HostRegistry()
        state = SimpleNamespace(
            tunnel_registry=TunnelRegistry(),
            host_registry=hosts,
            host_store=host_store,
            host_sharded=True,
            feature_flags=FeatureFlags(frozenset({Feature.FACTORY})),
            managed_launches=ManagedLaunchTracker(),
            sandbox_config=sandboxes,
        )
        return SimpleNamespace(state=state), ManagedStartupInputs(conversations, hosts)

    (first_app, first), (second_app, second) = replica(), replica()
    try:
        assert (
            await deliver_turn(
                first_app, first, session, "Update", user_id=None, stable_id="a" * 32
            )
            is None
        )
        await poll_until_async(lambda: not first._runner_wakes, timeout_s=60)
        assert (launcher.resumed, len(launcher.host_starts)) == (["sb-stopped"], 1)
        # The host reaching the other replica's notifier is not a failed wake.
        assert first._failed_runner_wakes == {}
        # A wake that found the sandbox stopped, but starts once its host is back.
        assert await second.wake_runner(second_app, session, None, sandbox=True)
        await poll_until_async(lambda: not second._runner_wakes, timeout_s=10)
        assert (launcher.resumed, len(launcher.host_starts)) == (["sb-stopped"], 1)
        assert conversations.list_pending_inputs(session.id) == []
    finally:
        await first.shutdown()
        await second.shutdown()


def test_a_failed_runner_wake_is_retried_soon_then_less_often() -> None:
    first = {_runner_wake_backoff_s(1, persistent=False) for _ in range(20)}
    assert all(20 <= delay <= 40 for delay in first) and len(first) > 1
    assert 45 <= _runner_wake_backoff_s(2, persistent=False) <= 75
    assert 10 * 60 <= _runner_wake_backoff_s(100, persistent=False) <= 20 * 60
    # A refusal that lasts until someone fixes the host waits as an automation does.
    assert _runner_wake_backoff_s(1, persistent=True) == unattended_relaunch_backoff_s(1)


@pytest.mark.asyncio
async def test_a_sandbox_wake_without_the_owners_credential_backs_off_as_a_lasting_refusal(
    db_uri: str,
) -> None:
    from omnigent.onboarding.sandboxes.base import OwnerCredentialMissingError
    from omnigent.server.managed_hosts import (
        ManagedLaunchTracker,
        ManagedSandboxConfig,
        ManagedSandboxDeployment,
    )
    from tests.server.helpers import FakeSandboxLauncher

    class NotConnected(FakeSandboxLauncher):
        """A provider the sandbox's owner hasn't connected."""

        def provision(self, name: str) -> str:
            self.provisioned_names.append(name)
            raise OwnerCredentialMissingError("Connect your account to start sandboxes")

        def terminate(self, sandbox_id: str) -> None:
            self.terminated.append(sandbox_id)

    conversations, host_store, session = _stopped_sandbox(db_uri)
    launcher = NotConnected()
    app = SimpleNamespace(
        state=SimpleNamespace(
            tunnel_registry={},
            host_registry=HostRegistry(),
            host_store=host_store,
            managed_launches=ManagedLaunchTracker(),
            sandbox_config=ManagedSandboxDeployment.single(
                ManagedSandboxConfig(
                    server_url="https://sandbox.example.test",
                    launcher_factory=lambda: launcher,
                    token_ttl_s=3600,
                    provider="modal",
                )
            ),
        )
    )
    inputs = ManagedStartupInputs(conversations, app.state.host_registry)
    deliver = functools.partial(
        deliver_turn,
        app,
        inputs,
        conv=session,
        text="Update",
        user_id=None,
        stable_id="a" * 32,
        automatic="ticket_update",
    )
    name = f"runner-wake-{session.id}"
    try:
        assert await deliver() is None
        await poll_until_async(lambda: bool(inputs._failed_runner_wakes), timeout_s=10)
        await poll_until_async(lambda: not _live_tasks(name), timeout_s=5)
        assert len(launcher.provisioned_names) == 1
        [(key, failed)] = inputs._failed_runner_wakes.items()
        assert failed.failures == 1
        # It waits as long as an automation would before waking the sandbox again.
        assert failed.retry_after - time.monotonic() > unattended_relaunch_backoff_s(1) - 60
        assert await deliver() is None
        assert _live_tasks(name) == []
        # Past its own wait, the launch tracker still holds the owner's sandbox back.
        inputs._failed_runner_wakes[key] = replace(failed, retry_after=0.0)
        assert await deliver() is None
        await poll_until_async(lambda: inputs._failed_runner_wakes[key].failures == 2, timeout_s=5)
        assert len(launcher.provisioned_names) == 1
        assert conversations.list_pending_inputs(session.id) == []
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
async def test_a_saved_turn_resumes_when_the_host_of_an_exited_runner_reconnects(
    db_uri: str,
) -> None:
    conversations, session, inputs, sent = _connected_host_inputs(db_uri)
    tunnels: dict[str, object] = {RUNNER: object()}
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry=tunnels))
    stable_id = "a" * 32
    try:
        assert await deliver_turn(
            app,
            inputs,
            session,
            "Update",
            user_id=None,
            stable_id=stable_id,
            automatic="ticket_update",
        )
        # The runner and its host leave before the drain dispatches the turn.
        tunnels.pop(RUNNER)
        inputs.hosts.deregister(HOST)
        await _settled(inputs, session.id, sent)
        assert sent == []
        [saved] = conversations.list_pending_inputs(session.id)
        assert (saved.id, saved.status) == (stable_id, "in_progress")
        # Its reconnect, here or on another replica, resumes the turn without a retry.
        receiver = ManagedStartupInputs(conversations, inputs.hosts)
        receiver.dispatch = inputs.dispatch
        try:
            _connect_host(inputs.hosts)
            receiver.host_changed(app, HOST)
            await poll_until_async(lambda: sent == ["Update"], timeout_s=5)
            await _settled(receiver, session.id, sent)
            # A later host update finds nothing left to deliver.
            receiver.host_changed(app, HOST)
            await poll_until_async(lambda: not receiver._workers, timeout_s=5)
            await _settled(receiver, session.id, sent)
        finally:
            await receiver.shutdown()
    finally:
        await inputs.shutdown()
    assert sent == ["Update"]
    assert conversations.list_pending_inputs(session.id) == []


@pytest.mark.asyncio
async def test_a_turn_for_a_host_on_another_replica_is_saved_by_that_replica(
    db_uri: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversations = SqlAlchemyConversationStore(db_uri)
    session = _host_session(conversations)
    host_store = HostStore(db_uri)
    host_store.upsert_on_connect(HOST, "Host", "owner@example.com")
    sent: list[str] = []

    def replica() -> tuple[SimpleNamespace, ManagedStartupInputs]:
        state = SimpleNamespace(
            tunnel_registry={},
            host_store=host_store,
            host_sharded=True,
            feature_flags=FeatureFlags(frozenset({Feature.FACTORY})),
        )
        inputs = ManagedStartupInputs(conversations, HostRegistry())
        inputs.dispatch = _recording_dispatch(conversations, sent)
        return SimpleNamespace(state=state), inputs

    (owner_app, owner), (other_app, other) = replica(), replica()
    starts = _RunnerStarts(monkeypatch, owner_app.state.tunnel_registry)
    starts.release.set()
    deliver = functools.partial(deliver_turn, text="Update", user_id=None, stable_id="a" * 32)
    try:
        _connect_host(owner.hosts)
        owner.host_changed(owner_app, HOST)
        await poll_until_async(lambda: not owner._workers, timeout_s=5)
        # The host's scan is over and its runner exited, so nothing there would see
        # a turn saved here: it is left for a retry on the host's replica.
        assert await deliver(other_app, other, session) is None
        assert conversations.list_pending_inputs(session.id) == []
        assert await deliver(owner_app, owner, session) is None
        await poll_until_async(lambda: RUNNER in owner_app.state.tunnel_registry, timeout_s=5)
        assert await deliver(owner_app, owner, session)
        await poll_until_async(lambda: sent == ["Update"], timeout_s=5)
        await _settled(owner, session.id, sent)
    finally:
        await owner.shutdown()
        await other.shutdown()
    assert conversations.list_pending_inputs(session.id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("race", ["start", "retire"])
async def test_concurrent_deliveries_leave_one_drain_that_shutdown_stops(
    db_uri: str, race: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    conversations, session, inputs, _ = _connected_host_inputs(db_uri)
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry={}))
    name = f"session-inputs-{session.id}"

    async def save() -> None:
        event = SessionEventInput(
            type="message",
            data={"role": "user", "content": [{"type": "input_text", "text": "Update"}]},
        )
        saved = await inputs.enqueue(
            session.id, event, user_id=None, headers=Headers(), first=False
        )
        # Submitted to a native harness, so a drain stays to wait for its receipt.
        assert conversations.transition_pending_input(
            session.id, saved.id, expected="in_progress", status="incomplete"
        )

    try:
        if race == "start":
            await save()
            # As a reconnecting host's resume and a delivered turn can, at once.
            assert await asyncio.gather(
                inputs.deliver_pending(app, session.id), inputs.deliver_pending(app, session.id)
            ) == [True, True]
        else:
            # A drain that ran out of inputs takes its last look as a new one starts.
            looking, resume = asyncio.Event(), asyncio.Event()
            has_undelivered = inputs.has_undelivered

            async def look_last(session_id: str) -> bool:
                if not looking.is_set():
                    looking.set()
                    await resume.wait()
                return await has_undelivered(session_id)

            monkeypatch.setattr(inputs, "has_undelivered", look_last)
            assert await inputs.deliver_pending(app, session.id)
            await asyncio.wait_for(looking.wait(), timeout=5)
            await save()
            assert await inputs.deliver_pending(app, session.id)
            resume.set()
        await poll_until_async(lambda: len(_live_tasks(name)) == 1, timeout_s=2)
        assert [task for task, _ in inputs._drains.values()] == _live_tasks(name)
    finally:
        drains = _live_tasks(name)
        await inputs.shutdown()
        survivors = [task for task in drains if not task.done()]
        for task in survivors:
            task.cancel()
    assert survivors == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("automatic", "accounting_enabled"),
    [(None, True), ("ticket_update", True), ("ticket_update", False)],
    ids=["authored", "accounting-on", "accounting-off"],
)
@pytest.mark.parametrize("host_id", [None, "e" * 32], ids=["no-host", "reconnecting-host"])
async def test_dropped_automatic_turn_gets_one_note_and_refused_notes_fail_visibly(
    db_uri: str,
    automatic: str | None,
    accounting_enabled: bool,
    host_id: str | None,
    client_for: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Disabled accounting keeps the quiet drop and only main's startup-label writes."""
    from omnigent.server.startup_inputs import automatic_kind
    from omnigent.stores.automatic_updates import parse_automatic_expiry

    app, client = client_for("factory,saved_message_delivery" if accounting_enabled else "factory")
    conversations = SqlAlchemyConversationStore(db_uri)
    agent = await create_test_agent(client)
    session = conversations.create_conversation(
        agent_id=agent["id"],
        runner_id=RUNNER,
        host_id=host_id,
        workspace="/workspace" if host_id else None,
    )
    assert app.state.startup_inputs is None
    inputs = app.state.session_inputs
    assert inputs is not None
    monkeypatch.setattr(app.state, "tunnel_registry", {RUNNER: object()})

    async def refuse(*_args: Any) -> dict[str, bool | str]:
        raise RuntimeError("the runner went away")

    sent: list[str] = []
    inputs.dispatch = refuse
    runner = _stub_runner(monkeypatch)
    monkeypatch.setattr("omnigent.server.routes.sessions._ensure_runner_relay_ready", AsyncMock())
    try:
        with recorded_statements(db_uri) as statements:
            assert await deliver_turn(
                app,
                inputs,
                session,
                "Update",
                user_id=None,
                stable_id="c" * 32,
                automatic=automatic,
            )
            await _settled(inputs, session.id, sent)
        left = conversations.list_pending_inputs(session.id)
        if not accounting_enabled:
            assert conversations.get_item(session.id, "c" * 32) is None
            assert left == []
            assert conversations.get_automatic_expiry(session.id) is None
            ledger_reads = [
                statement
                for statement in statements
                if statement.startswith("SELECT conversation_labels.value ")
            ]
            label_writes = [
                statement
                for statement in statements
                if statement.startswith(
                    (
                        "INSERT INTO conversation_labels ",
                        "UPDATE conversation_labels ",
                        "DELETE FROM conversation_labels ",
                    )
                )
            ]
            assert ledger_reads == []
            assert len(label_writes) == 2, label_writes
            return
        errors = [
            item for item in conversations.list_items(session.id).data if item.type == "error"
        ]
        assert [item.status for item in left] == ["failed"]
        assert len(errors) == 1
        if automatic:
            assert conversations.get_item(session.id, "c" * 32) is None
            [note] = left
            assert automatic_kind(note) is None
            assert conversations.get_automatic_expiry(session.id) == note.id
            assert "about 1 automatic update " in note.data.model_dump()["content"][0]["text"]
            assert (
                parse_automatic_expiry(conversations.get_automatic_expiry(session.id)).count == 0
            )
            await inputs._housekeeping(app, session.id)
            assert [item.id for item in conversations.list_pending_inputs(session.id)] == [note.id]
            assert await deliver_turn(
                app, inputs, session, "A person's instruction", user_id=None, stable_id="b" * 32
            )
            await _settled(inputs, session.id, sent)
            assert conversations.get_item(session.id, "b" * 32).status == "failed"
        if automatic is None:
            snapshot = await client.get(f"/v1/sessions/{session.id}")
            assert snapshot.status_code == 200, snapshot.text
            assert len(snapshot.json()["failed_inputs"]) == 1

            async def dispatch(
                context: StartupInputContext, session_id: str, event: SessionEventInput
            ):
                assert await context.claim(conversations, session_id)
                sent.append(event.data["content"][0]["text"])
                return {"queued": True}

            inputs.dispatch = dispatch
            retried = await client.post(
                f"/v1/sessions/{session.id}/events", json={"type": "retry_session"}
            )
            assert retried.status_code == 202, retried.text
            await _settled(inputs, session.id, sent)
            assert sent == ["Update"]
            assert conversations.list_pending_inputs(session.id) == []
            inputs.dispatch = refuse
            assert await deliver_turn(
                app, inputs, session, "Cancel this", user_id=None, stable_id="d" * 32
            )
            await _settled(inputs, session.id, sent)
            stopped = await client.post(
                f"/v1/sessions/{session.id}/events", json={"type": "interrupt"}
            )
            assert stopped.status_code == 202, stopped.text
            assert conversations.list_pending_inputs(session.id) == []
    finally:
        await inputs.shutdown()
        await runner.aclose()


@pytest.mark.asyncio
async def test_a_typed_message_behind_a_saved_turn_starts_the_exited_runner(
    db_uri: str, client_for: Any
) -> None:
    app, client = client_for("factory")
    conversations = SqlAlchemyConversationStore(db_uri)
    agent = await create_test_agent(client)
    session = _host_session(conversations, agent["id"])
    inputs = app.state.session_inputs
    _connect_host(inputs.hosts)
    sent: list[str] = []
    inputs.dispatch = _recording_dispatch(conversations, sent)
    # A turn saved while the runner was live, which then exited before delivering it.
    update = SessionEventInput(
        type="message",
        data={"role": "user", "content": [{"type": "input_text", "text": "Update"}]},
    )
    await inputs.enqueue(
        session.id, update, user_id=None, headers=Headers(), first=False, automatic="ticket_update"
    )
    try:
        typed = await client.post(
            f"/v1/sessions/{session.id}/events",
            json={
                "type": "message",
                "data": {"role": "user", "content": [{"type": "input_text", "text": "Hello"}]},
            },
        )
        assert typed.status_code == 202, typed.text
        assert typed.json()["queued"] is True
        await poll_until_async(lambda: sent == ["Update", "Hello"], timeout_s=5)
        await _settled(inputs, session.id, sent)
    finally:
        await inputs.shutdown()
    assert conversations.list_pending_inputs(session.id) == []


class _Projects:
    """Project session access that gives *member* Editor access to every session."""

    def __init__(self, member: str) -> None:
        self.member = member

    def session_levels(self, user_id: str | None, sessions: Any) -> dict[str, int]:
        return {session.id: LEVEL_EDIT for session in sessions} if user_id == self.member else {}

    def shares_input(self, user_id: str, session: Any) -> bool:
        return False


@pytest.mark.asyncio
@pytest.mark.parametrize("projects", [False, True])
async def test_saved_inputs_are_delivered_with_the_access_projects_confer(
    db_uri: str, projects: bool
) -> None:
    conversations = SqlAlchemyConversationStore(db_uri)
    session = conversations.create_conversation(agent_id=uuid.uuid4().hex, runner_id=RUNNER)
    inputs = ManagedStartupInputs(conversations, HostRegistry())
    if projects:
        inputs.session_access = _Projects("editor@example.com")
    seen: list[tuple[str | None, dict[str, int]]] = []

    async def dispatch(
        context: StartupInputContext, session_id: str, event: SessionEventInput
    ) -> dict[str, bool | str]:
        assert await context.claim(conversations, session_id)
        seen.append((context.user_id, project_session_levels(context.user_id, [session])))
        return {"queued": True}

    inputs.dispatch = dispatch
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry={RUNNER: object()}))
    try:
        assert await deliver_turn(
            app, inputs, session, "Hi", user_id="editor@example.com", stable_id="d" * 32
        )
        await _settled(inputs, session.id)
    finally:
        await inputs.shutdown()
    # The turn is the member's own, with the session access their project gives them.
    levels = {session.id: LEVEL_EDIT} if projects else {}
    assert seen == [("editor@example.com", levels)]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case", "host"),
    [
        *((case, "connected") for case in ("viewer", "project-editor", "archived")),
        *((case, "stopped-sandbox") for case in ("viewer", "project-editor")),
    ],
)
async def test_a_runner_starts_only_for_a_sender_who_may_post_to_a_live_session(
    db_uri: str, case: str, host: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    if host == "connected":
        conversations, session, inputs, _ = _connected_host_inputs(db_uri)
        host_store = None
    else:
        conversations, host_store, session = _stopped_sandbox(db_uri)
        inputs = ManagedStartupInputs(conversations, HostRegistry())
    author = "author@example.com"
    permissions = SqlAlchemyPermissionStore(db_uri)
    permissions.ensure_user(author)
    if case == "archived":
        permissions.grant(author, session.id, LEVEL_EDIT)
        conversations.update_conversation(session.id, archived=True)
        session = conversations.get_conversation(session.id)
        assert session is not None and session.archived
    else:
        # The author of a waiting ticket update was since made a Viewer of the session.
        permissions.grant(author, session.id, LEVEL_READ)
    if case == "project-editor":
        # Still an Editor through the session's project.
        inputs.session_access = _Projects(author)
    tunnels: dict[str, object] = {}
    app = SimpleNamespace(
        state=SimpleNamespace(
            tunnel_registry=tunnels,
            permission_store=permissions,
            host_store=host_store,
            sandbox_config=object() if host_store is not None else None,
        )
    )
    starts = _RunnerStarts(monkeypatch, tunnels)
    try:
        accepted = await deliver_turn(
            app,
            inputs,
            session,
            "Update",
            user_id=author,
            stable_id="a" * 32,
            automatic="ticket_update",
        )
        if case == "project-editor":
            assert accepted is None
            await poll_until_async(lambda: starts.calls == 1, timeout_s=5)
        else:
            # Dropped, as the message path would refuse it or nobody wants the session
            # any more, and no runner is started.
            assert accepted is False
            assert _live_tasks(f"runner-wake-{session.id}") == []
            assert starts.calls == 0
        assert conversations.list_pending_inputs(session.id) == []
    finally:
        await inputs.shutdown()


@pytest.mark.asyncio
async def test_a_full_queue_retries_new_inputs_and_accepts_saved_duplicates(db_uri: str) -> None:
    conversations = SqlAlchemyConversationStore(db_uri)
    session = conversations.create_conversation(agent_id=uuid.uuid4().hex, runner_id=RUNNER)
    inputs = ManagedStartupInputs(conversations, HostRegistry())
    app = SimpleNamespace(state=SimpleNamespace(tunnel_registry={RUNNER: object()}))
    try:
        entered = asyncio.Event()

        async def hold(*_args):
            entered.set()
            await asyncio.Future()

        inputs.dispatch = hold
        queued = [
            NewConversationItem(
                type="message",
                response_id=PENDING_INPUT_RESPONSE_ID,
                stable_id=f"{number:032x}",
                status="in_progress",
                data=MessageData(role="user", content=[{"type": "input_text", "text": "Waiting"}]),
            )
            for number in range(100)
        ]
        conversations.append(session.id, queued)
        fresh = "e" * 32
        assert inputs.drains_here(app, session)
        assert (
            await deliver_turn(
                app,
                inputs,
                session,
                "Fresh digest",
                user_id="editor@example.com",
                stable_id=fresh,
                automatic="ticket_update",
            )
            is None
        )
        assert conversations.get_item(session.id, fresh) is None
        assert len(conversations.list_pending_inputs(session.id)) == 100
        # A duplicate is accepted because its input exists, even while the queue is full.
        assert await deliver_turn(
            app,
            inputs,
            session,
            "Retry",
            user_id="editor@example.com",
            stable_id="0" * 32,
        )
        await asyncio.wait_for(entered.wait(), 5)
        conversations.append(
            session.id,
            [
                NewConversationItem(
                    type="message",
                    response_id="received",
                    stable_id="0" * 32,
                    replaces_pending_id="0" * 32,
                    data=MessageData(
                        role="user", content=[{"type": "input_text", "text": "Waiting"}]
                    ),
                )
            ],
        )
        assert await deliver_turn(
            app,
            inputs,
            session,
            "Fresh digest",
            user_id="editor@example.com",
            stable_id=fresh,
            automatic="ticket_update",
        )
        saved = conversations.get_item(session.id, fresh)
        assert saved is not None and saved.data.startup_options.automatic == "ticket_update"
    finally:
        await inputs.shutdown()

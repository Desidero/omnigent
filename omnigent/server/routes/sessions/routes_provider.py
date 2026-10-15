"""Switch a running session to another provider of its harness family.

A session's provider is fixed in its runner's environment, so a switch saves
the new choice and restarts the runner: at once when the runner is idle, else
when its current turn ends. A session goes idle before its last reply is on the
server, so the restart also waits until the runner has nothing left to send
(:func:`_output_sent`), and for a tool call left running in the background.
Background shells may never end, so they are stopped. A runner reports the provider it was launched on, so
a restart that a server restart or a refused stop interrupted is noticed when
the runner reconnects. Until then the runner finishes the work it has, and
nothing new starts there (:func:`refuse_turn_before_switch`). Claude keeps
the conversation in its config directory, so the new runner resumes it as long
as both providers share that directory, which the host reports as a
``switch_group``.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Request
from pydantic import BaseModel

from omnigent.db.db_models import current_workspace_id, workspace_scope
from omnigent.entities import Conversation
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.host.frames import CAP_SESSION_PROVIDER
from omnigent.runner.routing import RunnerRouter
from omnigent.server.auth import LEVEL_OWNER, AuthProvider
from omnigent.server.host_registry import HostRegistry
from omnigent.server.routes._auth_helpers import require_access, require_user
from omnigent.server.routes._errors import session_not_found
from omnigent.server.routes._sessions.common import (
    _session_background_task_count_cache,
    _session_status_cache,
)
from omnigent.server.routes._sessions.helpers import (
    _get_runner_client,
    _resolve_harness,
    _session_provider,
    _set_background_tasks,
    _validated_provider_override,
)
from omnigent.server.routes._sessions.orchestration import (
    _MID_TURN_STATUSES,
    _forwards_in_flight,
    _is_native_terminal_session,
    _stop_host_runner_intentionally,
)
from omnigent.server.routes.host_providers import request_host_providers
from omnigent.stores.agent_store import AgentStore
from omnigent.stores.conversation_store import ConversationStore
from omnigent.stores.permission_store import PermissionStore

_logger = logging.getLogger(__name__)

# Harnesses whose conversation a new runner resumes from the shared Claude directory.
_SWITCHABLE_HARNESSES = frozenset({"claude-native", "claude-sdk"})
_RUNNER_EXIT_TIMEOUT_S = 15.0
_RUNNER_EXIT_POLL_S = 0.2
_OUTPUT_POLL_S = 0.25
_OUTPUT_REQUEST_TIMEOUT_S = 5.0
# Longest a restart waits for an idle runner's output, so a switch can't hang on it.
_OUTPUT_TIMEOUT_S = 30.0
# The same for a runner from before runners could say what they still have to send.
_UNREPORTED_OUTPUT_TIMEOUT_S = 5.0
_TOOL_CALLS_POLL_S = 2.0


class SwitchPendingError(OmnigentError):
    """A turn was refused because its runner is about to change accounts."""


class SessionProviderRequest(BaseModel):
    """Body of ``POST /v1/sessions/{id}/provider``.

    :param provider: A ``providers:`` entry name on the session's host, e.g.
        ``"claude-max2"``, or ``None`` for the host default.
    """

    provider: str | None


class SessionProviderResponse(BaseModel):
    """Result of a provider switch.

    :param provider_override: The session's provider now, ``None`` for the
        host default.
    :param applied: ``"now"`` when the runner restarts (or starts) on it right
        away, ``"after_turn"`` when it restarts once its work in progress ends.
    :param stops_background_tasks: Background shells last reported on the runner,
        which its restart stops.
    """

    provider_override: str | None
    applied: Literal["now", "after_turn"]
    stops_background_tasks: int = 0


@dataclass
class _PendingSwitch:
    """A runner restart waiting for its sessions to go idle, or under way.

    ``running_on`` is the provider the runner was launched on, ``""`` for the
    host default. ``tool_calls`` are the sessions with a background tool call it waits for.
    """

    session_id: str
    running_on: str
    workspace_id: int
    app_state: Any
    conversation_store: ConversationStore
    runner_router: RunnerRouter | None
    host_registry: HostRegistry
    restart: asyncio.Task[bool] | None = None
    stopping: bool = False
    tool_calls: frozenset[str] = frozenset()
    polling: bool = False

    @property
    def restarting(self) -> bool:
        """Whether the runner is being replaced right now, past waiting for its output."""
        return self.stopping and self.restart is not None and not self.restart.done()


# custom-lint: disable-next=workspace-scoped-cache -- keyed by globally unique runner_id
_pending_switches: dict[str, _PendingSwitch] = {}
# custom-lint: disable-next=workspace-scoped-cache -- set of Task objects
_switch_tasks: set[asyncio.Task[Any]] = set()


def _spawn(coro: Any) -> asyncio.Task[Any]:
    """Run *coro* in the background, keeping a reference until it finishes."""
    task: asyncio.Task[Any] = asyncio.get_running_loop().create_task(coro)
    _switch_tasks.add(task)
    task.add_done_callback(_switch_tasks.discard)
    return task


def note_session_status(status: str) -> None:
    """Apply pending switches whose runners went idle. Called on status edges.

    :param status: The session's new status, e.g. ``"idle"``.
    """
    if _pending_switches and status not in _MID_TURN_STATUSES:
        _spawn(_apply_ready_switches())


async def _runner_sessions(
    runner_id: str, conversation_store: ConversationStore
) -> dict[str, str | None]:
    """Return the status of each session on *runner_id*."""
    statuses = await asyncio.to_thread(
        conversation_store.list_runner_session_statuses, runner_id, limit=1000
    )
    return {
        session_id: _session_status_cache.get(session_id, persisted)
        for session_id, persisted in statuses
    }


async def _busy_sessions(runner_id: str, conversation_store: ConversationStore) -> dict[str, str]:
    """Return the status of each session on *runner_id* with a turn or sub-agents at work."""
    sessions = await _runner_sessions(runner_id, conversation_store)
    return {
        session_id: status
        for session_id, status in sessions.items()
        if status is not None and status in _MID_TURN_STATUSES
    }


async def _apply_ready_switches() -> None:
    """Restart every pending runner whose sessions are all idle now."""

    async def apply(runner_id: str, pending: _PendingSwitch) -> None:
        with workspace_scope(pending.workspace_id):
            while not await _busy_sessions(runner_id, pending.conversation_store):
                # Work that called off a restart can be over before this looks again.
                if _pending_switches.get(runner_id) is not pending or await _restart(runner_id):
                    return
                if pending.tool_calls:
                    # Nothing reports a tool call's end as such; one task keeps looking.
                    if pending.polling:
                        return
                    pending.polling = True
                    try:
                        await asyncio.sleep(_TOOL_CALLS_POLL_S)
                    finally:
                        pending.polling = False

    await asyncio.gather(*(apply(*waiting) for waiting in list(_pending_switches.items())))


async def _wait_for_runner_exit(session_id: str, runner_router: RunnerRouter | None) -> None:
    """Wait until the stopped runner's tunnel is gone, so a wake relaunches."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _RUNNER_EXIT_TIMEOUT_S
    while await _get_runner_client(session_id, runner_router) is not None:
        if loop.time() >= deadline:
            raise TimeoutError(f"runner for {session_id} did not exit after a provider switch")
        await asyncio.sleep(_RUNNER_EXIT_POLL_S)


@dataclass
class _RunnerWork:
    """What an idle runner has left: output to send, and sessions with a tool call running."""

    unsent: dict[str, str] = field(default_factory=dict)
    tool_calls: frozenset[str] = frozenset()


async def _runner_work(session_id: str, runner_router: RunnerRouter | None) -> _RunnerWork | None:
    """Ask the session's runner what a stop would lose.

    :returns: ``None`` when the runner is too old to say.
    """
    client = await _get_runner_client(session_id, runner_router)
    if client is None:
        return _RunnerWork()  # Gone: nothing more will come from it.
    try:
        # The runner tunnel ignores the client's own timeouts.
        async with asyncio.timeout(_OUTPUT_REQUEST_TIMEOUT_S):
            response = await client.get("/v1/unsent-output")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        body = response.json()
        return _RunnerWork(dict(body["unsent"]), frozenset(body.get("tool_calls") or ()))
    except (httpx.HTTPError, TimeoutError, KeyError, TypeError, ValueError) as exc:
        return _RunnerWork({session_id: f"no answer: {type(exc).__name__}"})


async def _output_sent(runner_id: str, pending: _PendingSwitch) -> bool:
    """Wait until the server has everything the idle *runner_id* produced.

    That includes a finished sub-agent's result reaching its parent, which starts a
    turn, and a message on its way there, let through just before the switch. The wait is
    bounded, so output that can't be sent only delays the switch.

    :returns: ``False`` when the restart is off: work started, a tool call still runs in
        the background, or the switch was cancelled.
    """
    store = pending.conversation_store
    loop = asyncio.get_running_loop()
    started = loop.time()
    while True:
        # Read before the runner is asked: a message it took by then shows as its turn.
        arriving = [
            session_id
            for session_id in await _runner_sessions(runner_id, store)
            if session_id in _forwards_in_flight
        ]
        work = await _runner_work(pending.session_id, pending.runner_router)
        # Checked after the runner answered, because its last output can start a turn.
        if (
            await _busy_sessions(runner_id, store)
            or _pending_switches.get(runner_id) is not pending
        ):
            return False
        pending.tool_calls = work.tool_calls if work is not None else frozenset()
        if pending.tool_calls:
            return False
        unsent = {
            **(work.unsent if work is not None else {}),
            **dict.fromkeys(arriving, "message"),
        }
        if work is not None and not unsent:
            return True
        waited = loop.time() - started
        too_old = work is None and not arriving
        if waited >= (_UNREPORTED_OUTPUT_TIMEOUT_S if too_old else _OUTPUT_TIMEOUT_S):
            _logger.warning(
                "Provider switch restarts runner %s after %.0fs without its output confirmed: %s",
                runner_id,
                waited,
                "the runner is too old to say" if too_old else unsent,
                extra={"session_id": pending.session_id},
            )
            return True
        await asyncio.sleep(_OUTPUT_POLL_S)


async def _restart(runner_id: str) -> bool:
    """Run the pending restart of *runner_id*, or join the one under way.

    :returns: ``False`` when work on the runner called it off.
    """
    pending = _pending_switches.get(runner_id)
    if pending is None:
        return True
    if pending.restart is None or pending.restart.done():
        pending.restart = _spawn(_restart_runner(runner_id, pending))
    return await asyncio.shield(pending.restart)


def _launched_on(app_state: Any, runner_id: str) -> str | None:
    """Return the provider *runner_id* reports, ``None`` when offline or too old to say."""
    tunnels = getattr(app_state, "tunnel_registry", None)
    connection = tunnels.get(runner_id) if tunnels is not None else None
    hello = getattr(connection, "hello", None)
    return hello.session_provider if hello is not None else None


async def _restart_runner(runner_id: str, pending: _PendingSwitch) -> bool:
    """Stop *runner_id* and bring its session back up on the saved provider.

    Failures are logged. The switch stays pending until the runner is gone; the
    session then starts on the new provider with its next message.

    :returns: ``False`` when work on the runner called the restart off.
    """
    from omnigent.server.routes.sessions.routes_core import wake_native_runner

    store = pending.conversation_store
    pending.stopping = False
    with workspace_scope(pending.workspace_id):
        try:
            if not await _output_sent(runner_id, pending):
                return False
            pending.stopping = True
            conv = await asyncio.to_thread(store.get_conversation, pending.session_id)
            # Another launch already replaced the runner with one on the saved provider.
            if conv is None or conv.runner_id != runner_id or conv.host_id is None:
                _pending_switches.pop(runner_id, None)
                return True
            sessions = await _runner_sessions(runner_id, store)
            stopped = await _stop_host_runner_intentionally(
                conv.id, conv.host_id, runner_id, pending.host_registry, store
            )
            if not stopped:
                _logger.warning(
                    "Provider switch could not stop runner %s for %s",
                    runner_id,
                    conv.id,
                    extra={"session_id": conv.id},
                )
                return True
            await _wait_for_runner_exit(conv.id, pending.runner_router)
            _pending_switches.pop(runner_id, None)
            for session_id in sessions:
                if session_id in _session_background_task_count_cache:
                    # Its shells ended with the runner, and nothing else would report that.
                    _set_background_tasks(session_id, 0, None)
            if not _is_native_terminal_session(conv):
                return True
            host_id = conv.host_id
            conv = await asyncio.to_thread(store.get_conversation, conv.id) or conv
            if conv.host_id != host_id:
                # Moved while its runner stopped; its new host starts it on the saved account.
                return True
            await wake_native_runner(
                pending.app_state,
                conv,
                store,
                pending.runner_router,
                offline_message="The session host went offline during a provider switch.",
                expected_host_id=host_id,
            )
        except Exception:
            _logger.warning(
                "Provider switch restart failed for %s",
                pending.session_id,
                exc_info=True,
                extra={"session_id": pending.session_id},
            )
        return True


def _runner_owner(conv: Conversation, store: ConversationStore) -> Conversation:
    """Return the session *conv*'s runner was launched for."""
    seen: set[str] = set()
    while conv.parent_conversation_id is not None and conv.id not in seen:
        seen.add(conv.id)
        parent = store.get_conversation(conv.parent_conversation_id)
        if parent is None or parent.runner_id != conv.runner_id:
            break
        conv = parent
    return conv


async def _note_runner_provider(
    app_state: Any,
    conv: Conversation,
    conversation_store: ConversationStore,
    runner_router: RunnerRouter | None,
    host_registry: HostRegistry | None,
    *,
    owns_runner: bool = False,
) -> bool:
    """Whether *conv*'s live runner must restart, registering the switch if so.

    A runner from before runners reported their provider is left alone.

    :param owns_runner: The runner is known to have been launched for *conv*.
    """
    runner_id = conv.runner_id
    if runner_id is None or host_registry is None:
        return False
    if runner_id in _pending_switches:
        return True
    launched_on = _launched_on(app_state, runner_id)
    if launched_on is None:
        return False
    owner = (
        conv if owns_runner else await asyncio.to_thread(_runner_owner, conv, conversation_store)
    )
    if owner.host_id is None:
        return False
    provider = await asyncio.to_thread(_session_provider, owner, conversation_store)
    if launched_on == (provider or ""):
        return False
    _pending_switches[runner_id] = _PendingSwitch(
        session_id=owner.id,
        running_on=launched_on,
        workspace_id=current_workspace_id(),
        app_state=app_state,
        conversation_store=conversation_store,
        runner_router=runner_router,
        host_registry=host_registry,
    )
    return True


async def note_runner_connected(
    app_state: Any,
    convs: list[Conversation],
    conversation_store: ConversationStore,
    runner_router: RunnerRouter | None,
    host_registry: HostRegistry,
) -> None:
    """Resume a switch that a server restart interrupted.

    :param app_state: The FastAPI ``app.state``.
    :param convs: The sessions bound to the runner that connected.
    :param conversation_store: Store for the sessions.
    :param runner_router: Routes requests to the runner.
    :param host_registry: The connected hosts.
    """
    bound_ids = {conv.id for conv in convs}
    for conv in convs:
        if conv.parent_conversation_id in bound_ids:
            continue  # Its parent, checked too, is closer to the runner's owner.
        if await _note_runner_provider(
            app_state, conv, conversation_store, runner_router, host_registry, owns_runner=True
        ):
            _spawn(_apply_ready_switches())
            return


async def refuse_turn_before_switch(
    conv: Conversation, conversation_store: ConversationStore, *, own_traffic: bool = False
) -> None:
    """Fail when a turn started now would be new work on the account *conv*'s runner is leaving.

    The one rule for a waiting switch: work in progress finishes on the old
    account, nothing new starts there. Input for a session in a turn joins that
    turn. A session whose own turn ended while its sub-agents go on is not in
    one. Every dispatch checks this after its last rebind to another runner.

    :param own_traffic: Whether the work in progress sent this itself: a request
        with the bound runner's authority (a finished sub-agent waking its
        parent, a parent giving a sub-agent more work) or a timer the session set.
    :raises SwitchPendingError: ``conflict``, naming the awaited account and what
        the switch waits for.
    """
    if own_traffic or not _pending_switches:
        return
    # The caller's row may predate a rebind to the runner the turn now goes to.
    bound = await asyncio.to_thread(conversation_store.get_conversation, conv.id) or conv
    pending = _pending_switches.get(bound.runner_id or "")
    if pending is None:
        return
    busy = await _busy_sessions(bound.runner_id or "", conversation_store)
    if busy.get(conv.id) == "running":
        return

    def describe() -> tuple[str, str]:
        owner = conversation_store.get_conversation(pending.session_id)
        provider = _session_provider(owner, conversation_store) if owner is not None else None

        def titles(session_ids: list[str]) -> list[str]:
            shown = [conversation_store.get_conversation(id_) for id_ in session_ids[:3]]
            names = [repr(session.title or session.id) for session in shown if session is not None]
            if len(session_ids) > 3:
                names.append(f"{len(session_ids) - 3} more")
            return names

        names = titles([session_id for session_id in busy if session_id != conv.id])
        if not names and conv.id in busy:
            names = ["this session's background work"]
        if not busy and pending.tool_calls:
            calling = sorted(pending.tool_calls - {conv.id})
            owners = ["this session"] if conv.id in pending.tool_calls else []
            names = [f"the background tool call in {', '.join([*owners, *titles(calling)])}"]
        return (
            f"account {provider!r}" if provider else "the host's default account",
            ", ".join(names),
        )

    account, names = await asyncio.to_thread(describe)
    until = f"until {names} is done" if names else "while its runner restarts"
    raise SwitchPendingError(
        f"Waiting to switch to {account} {until}. Send this again then, or pick the "
        "previous account to stay on it.",
        code=ErrorCode.CONFLICT,
    )


async def finish_switch_before_turn(
    app_state: Any,
    conv: Conversation,
    conversation_store: ConversationStore,
    runner_router: RunnerRouter | None,
    *,
    own_traffic: bool = False,
) -> Conversation:
    """Restart *conv*'s runner first if it is idle on another provider than the saved one.

    A runner with work in progress is kept: a shell may still use it, and a turn
    is up to :func:`refuse_turn_before_switch`.

    :param own_traffic: Whether the runner sent this itself. It is then not idle, and
        the restart would wait for the very request that waits here.
    :returns: The session, re-read when its runner was replaced.
    :raises OmnigentError: ``runner_unavailable`` when the old runner did not
        stop.
    """
    if not await _note_runner_provider(
        app_state,
        conv,
        conversation_store,
        runner_router,
        getattr(app_state, "host_registry", None),
    ):
        return conv
    runner_id = conv.runner_id or ""
    if await _get_runner_client(conv.id, runner_router) is None:
        # Already gone: the turn's own launch uses the saved provider.
        _pending_switches.pop(runner_id, None)
        return conv
    pending = _pending_switches.get(runner_id)
    if (pending is None or not pending.restarting) and (
        own_traffic or await _busy_sessions(runner_id, conversation_store)
    ):
        return conv
    if not await _restart(runner_id):
        return conv
    if runner_id in _pending_switches:
        raise OmnigentError(
            "The session is still running on its previous account, because its host did "
            "not stop it. Try again once the host is connected.",
            code=ErrorCode.RUNNER_UNAVAILABLE,
        )
    return await asyncio.to_thread(conversation_store.get_conversation, conv.id) or conv


def _default_row(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    return next((row for row in rows if row.get("default")), None)


async def _check_switch_target(
    host_registry: HostRegistry,
    conv: Conversation,
    harness: str,
    provider: str | None,
    *,
    running_on: str | None,
) -> str:
    """Fail unless *provider* is ready on the host and shares the session's directory.

    :param running_on: The provider the session uses now, its own or the one it
        follows; ``None`` for the host default.
    :returns: The provider's name, also when *provider* is ``None``.
    :raises OmnigentError: When the host is offline or too old, the provider is
        unknown or not ready, or it keeps a separate login directory.
    """
    host_conn = host_registry.get(conv.host_id) if conv.host_id else None
    if host_conn is None:
        raise OmnigentError(
            "The session's host is offline. Reconnect it and retry.",
            code=ErrorCode.RUNNER_UNAVAILABLE,
        )
    if CAP_SESSION_PROVIDER not in host_conn.hello.capabilities:
        raise OmnigentError(
            "Update the host to switch a session's provider.", code=ErrorCode.INVALID_INPUT
        )
    result = await request_host_providers(
        host_registry=host_registry, host_conn=host_conn, harness=harness
    )
    if result.status != "ok":
        raise OmnigentError(
            result.error or "The host could not list its providers.",
            code=ErrorCode.RUNNER_UNAVAILABLE,
        )
    rows = list(result.providers)
    by_name = {row["name"]: row for row in rows}
    target = by_name.get(provider) if provider else _default_row(rows)
    if target is None:
        raise OmnigentError(
            f"Provider {provider!r} is not configured on the session's host.",
            code=ErrorCode.INVALID_INPUT,
        )
    if not target["ready"]:
        raise OmnigentError(
            f"Account {target['name']!r} cannot be used on the session's host: it is not "
            "signed in there, or the host's settings replace it.",
            code=ErrorCode.INVALID_INPUT,
        )
    current = by_name.get(running_on) if running_on else _default_row(rows)
    if current is None and running_on:
        # Its login directory, and so the conversation's, is unknown now.
        raise OmnigentError(
            f"This session's provider {running_on!r} is no longer configured on "
            "its host. Restore it there, or fork the session onto another provider.",
            code=ErrorCode.INVALID_INPUT,
        )
    group = target.get("switch_group")
    if group is None or current is None or current.get("switch_group") != group:
        raise OmnigentError(
            f"{target['name']!r} keeps a separate login and conversation history. "
            "Start a new session on it instead.",
            code=ErrorCode.INVALID_INPUT,
        )
    return str(target["name"])


async def switch_session_provider(
    app_state: Any,
    conv: Conversation,
    provider: str | None,
    *,
    agent_store: AgentStore,
    conversation_store: ConversationStore,
    runner_router: RunnerRouter | None,
    host_registry: HostRegistry,
) -> SessionProviderResponse:
    """Save *provider* for *conv* and restart its runner on it.

    :param app_state: The FastAPI ``app.state``.
    :param conv: The session to switch.
    :param provider: The provider name, or ``None`` for the host default.
    :param agent_store: Store for the session's agent.
    :param conversation_store: Store for the session.
    :param runner_router: Routes requests to the session's runner.
    :param host_registry: The connected hosts.
    :returns: The saved provider and when the switch applies.
    :raises OmnigentError: When the session or provider cannot switch.
    """
    harness = _resolve_harness(conv)
    if harness is None or harness not in _SWITCHABLE_HARNESSES:
        raise OmnigentError(
            "Only Claude sessions can switch providers while they run.",
            code=ErrorCode.INVALID_INPUT,
        )
    owner = await asyncio.to_thread(_runner_owner, conv, conversation_store)
    if conv.host_id is None or (conv.runner_id is not None and owner.id != conv.id):
        raise OmnigentError(
            "This session runs on another session's runner; switch the provider there.",
            code=ErrorCode.INVALID_INPUT,
        )
    agent = await asyncio.to_thread(agent_store.get, conv.agent_id) if conv.agent_id else None
    if agent is None:
        raise OmnigentError("The session's agent no longer exists.", code=ErrorCode.INVALID_INPUT)

    def validate(name: str | None) -> str | None:
        return _validated_provider_override(
            name,
            agent,
            host_id=conv.host_id,
            host_type="external",
            harness=harness,
            sub_agent_name=conv.sub_agent_name,
        )

    await asyncio.to_thread(validate, provider)
    # A sub-agent without a provider follows its parent's, so its default is saved by name.
    names_default = provider is None and conv.parent_conversation_id is not None
    if (
        not names_default
        and provider == conv.provider_override
        and not await _note_runner_provider(
            app_state, conv, conversation_store, runner_router, host_registry
        )
    ):
        return SessionProviderResponse(provider_override=provider, applied="now")
    previous = await asyncio.to_thread(_session_provider, conv, conversation_store)
    target = await _check_switch_target(
        host_registry, conv, harness, provider, running_on=previous
    )
    waiting = _pending_switches.get(conv.runner_id or "")
    # So is a default the runner is on by name: picking it again cancels a waiting switch.
    if names_default or (
        provider is None and waiting is not None and waiting.running_on == target
    ):
        provider = await asyncio.to_thread(validate, target)
    updated = await asyncio.to_thread(conversation_store.set_provider_override, conv.id, provider)
    if updated is None:
        raise session_not_found()
    runner_id = updated.runner_id
    if runner_id is None or await _get_runner_client(updated.id, runner_router) is None:
        # Nothing runs yet: the next launch starts on the saved provider.
        return SessionProviderResponse(provider_override=provider, applied="now")
    # A restart under way reads the saved provider when it relaunches.
    launched_on = _launched_on(app_state, runner_id)
    pending = _pending_switches.setdefault(
        runner_id,
        _PendingSwitch(
            session_id=updated.id,
            running_on=(previous or "") if launched_on is None else launched_on,
            workspace_id=current_workspace_id(),
            app_state=app_state,
            conversation_store=conversation_store,
            runner_router=runner_router,
            host_registry=host_registry,
        ),
    )
    if pending.running_on == (provider or "") and not pending.restarting:
        # Back on the account it never left: nothing to wait for.
        _pending_switches.pop(runner_id, None)
        return SessionProviderResponse(provider_override=provider, applied="now")
    shells = sum(
        _session_background_task_count_cache.get(session_id, 0)
        for session_id in await _runner_sessions(runner_id, conversation_store)
    )
    waits = bool(await _busy_sessions(runner_id, conversation_store))
    if not waits:
        work = await _runner_work(updated.id, runner_router)
        pending.tool_calls = work.tool_calls if work is not None else frozenset()
        waits = bool(pending.tool_calls)
        _spawn(_apply_ready_switches())
    return SessionProviderResponse(
        provider_override=provider,
        applied="after_turn" if waits else "now",
        stops_background_tasks=shells,
    )


def register_provider_routes(
    router: APIRouter,
    *,
    conversation_store: ConversationStore,
    agent_store: AgentStore,
    runner_router: RunnerRouter | None = None,
    auth_provider: AuthProvider | None = None,
    permission_store: PermissionStore | None = None,
    host_registry: HostRegistry | None = None,
) -> None:
    """Register ``POST /v1/sessions/{id}/provider`` on *router*."""

    @router.post("/sessions/{session_id}/provider")
    async def set_session_provider(
        request: Request, session_id: str, body: SessionProviderRequest
    ) -> SessionProviderResponse:
        """Switch a running session to another provider, e.g. another Claude account.

        Owner-only: the provider decides which of the host owner's accounts
        pays for the session.
        """
        user_id = require_user(request, auth_provider)
        await require_access(
            user_id, session_id, LEVEL_OWNER, permission_store, conversation_store
        )
        if host_registry is None:
            raise OmnigentError(
                "This server has no connected hosts.", code=ErrorCode.INVALID_INPUT
            )
        conv = await asyncio.to_thread(conversation_store.get_conversation, session_id)
        if conv is None:
            raise session_not_found()
        return await switch_session_provider(
            request.app.state,
            conv,
            body.provider,
            agent_store=agent_store,
            conversation_store=conversation_store,
            runner_router=runner_router,
            host_registry=host_registry,
        )

"""Relay the status of a child on another account to its parent's runner.

A ``sys_session_create`` child started on another account runs in its own
runner. The dispatch its parent waits on, the parent's inbox and its wake live
in the parent's runner, which never sees the child's status edges: they reach
the child's own runner. This relays the edges that runner would have acted on
had it hosted the child, so the parent gets the start, the one result and the
wake as for any child.
"""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Any

import httpx

from omnigent.harness_aliases import is_native_harness
from omnigent.server.subagent_activity import native_subagent_terminal_status

if TYPE_CHECKING:
    from omnigent.entities import Conversation
    from omnigent.server.routes._sessions.helpers import _RunnerForwardResult
    from omnigent.stores import ConversationStore

_logger = logging.getLogger(__name__)

_RELAY_TIMEOUT_S = 5.0
# Waits before each retry of a turn's end the parent's runner did not take.
_TERMINAL_RETRY_DELAYS_S = (1.0, 4.0, 15.0, 60.0)
# custom-lint: disable-next=workspace-scoped-cache -- set of Task objects
_retry_tasks: set[asyncio.Task[None]] = set()


def runs_in_own_account_runner(child: Conversation) -> bool:
    """Whether *child* was started on another account, in a runner of its own.

    :param child: The session row.
    :returns: ``True`` for a host-bound child with a provider of its own.
    """
    return (
        child.parent_conversation_id is not None
        and child.provider_override is not None
        and child.host_id is not None
    )


async def parent_on_another_runner(
    child: Conversation, conversation_store: ConversationStore
) -> Conversation | None:
    """Return the parent of a child that runs in a runner other than its parent's.

    :param child: The session row.
    :param conversation_store: Store used to read the parent's binding.
    :returns: The parent row, or ``None`` when the child shares its parent's
        runner, has none of its own, or its parent has no runner binding.
    """
    if not runs_in_own_account_runner(child):
        return None
    assert child.parent_conversation_id is not None
    parent = await asyncio.to_thread(
        conversation_store.get_conversation, child.parent_conversation_id, label_keys=()
    )
    if parent is None or parent.runner_id is None or parent.runner_id == child.runner_id:
        return None
    return parent


def forwarded_status_for_parent(
    data: dict[str, Any], harness: str | None
) -> dict[str, Any] | None:
    """The forwarder edge, as the parent's runner should act on it.

    The parent's runner does not host the child, so it cannot tell a Claude
    turn's end from a pane lull. A terminal edge carries its outcome, decided
    by the rule the server applies to sub-agent returns; an edge with no
    outcome is not relayed.

    :param data: The ``external_session_status`` data, e.g.
        ``{"status": "idle", "turn_completed": True}``.
    :param harness: The child's harness, e.g. ``"claude-native"``.
    :returns: The data to relay, or ``None`` for an edge the parent ignores.
    """
    status = data.get("status")
    if status in ("running", "waiting"):
        return dict(data)
    if status not in ("idle", "failed"):
        return None
    outcome = native_subagent_terminal_status(
        status,
        harness=harness,
        turn_outcome=data.get("turn_outcome"),
        turn_completed=data.get("turn_completed"),
    )
    if outcome is None:
        return None
    return {**data, "turn_outcome": outcome}


def runner_status_for_parent(
    event: dict[str, Any],
    *,
    harness: str | None,
    turn_end: str | None,
    response_id: str | None,
) -> dict[str, Any] | None:
    """A runner-stream status edge of the child, as the parent's runner should act on it.

    The same rules as a co-located child: any busy edge acknowledges the
    start (a Claude pane's comes only from its activity watcher); a turn the
    runner runs itself (an SDK harness) ends with the runner's outcome; a
    native turn's end comes from its forwarder instead, so only a failed or
    cancelled prompt delivery (a runner response that ended) is relayed for it.

    :param event: The runner's ``session.status`` event, e.g.
        ``{"type": "session.status", "status": "idle"}``.
    :param harness: The child's harness, e.g. ``"claude-sdk"``.
    :param turn_end: The outcome of the turn's terminal response event
        (``"completed"``, ``"failed"`` or ``"cancelled"``), or ``None`` when
        no response ended since the last status edge.
    :param response_id: The response that ended, e.g. ``"resp_abc"``.
    :returns: ``external_session_status`` data, or ``None`` to relay nothing.
    """
    status = event.get("status")
    native = is_native_harness(harness)
    # A native prompt's delivery often ends before the pane reports busy.
    delivered = native and turn_end == "completed"
    if status in ("running", "waiting") and (turn_end is None or delivered):
        return {"status": status}
    if status == "failed" and not native:
        outcome = "failed"
    elif status == "failed" and turn_end in ("failed", "cancelled"):
        # A native pane's own failed status is a UI signal; only a delivery that failed
        # or was cancelled ends its turn.
        outcome = turn_end
    elif status in ("idle", "waiting") and turn_end is not None:
        # ``waiting``: the turn ended while the child's own children still run.
        outcome = turn_end
    else:
        return None
    if native and outcome == "completed":
        return None
    data: dict[str, Any] = {
        "status": "failed" if outcome == "failed" else "idle",
        "turn_outcome": outcome,
    }
    if outcome == "completed":
        data["turn_completed"] = True
    if response_id:
        data["response_id"] = response_id
    error = event.get("error")
    message = error.get("message") if isinstance(error, dict) else None
    if outcome == "failed" and isinstance(message, str) and message:
        data["output"] = f"Error: sub-agent turn failed: {message}"
    return data


async def relay_to_parent_runner(
    child: Conversation,
    parent: Conversation,
    data: dict[str, Any],
    runner_router: Any,
) -> _RunnerForwardResult | None:
    """POST one child status edge to the parent's runner.

    :param child: The child the edge is about.
    :param parent: Its parent, on another runner.
    :param data: ``external_session_status`` data, e.g. ``{"status": "running"}``.
    :param runner_router: The server's runner router, or ``None`` in-process.
    :returns: The runner's answer, or ``None`` when it could not be reached.
    """
    from omnigent.server.routes._sessions.helpers import (
        _get_runner_client,
        _RunnerForwardResult,
    )

    try:
        client = await _get_runner_client(parent.id, runner_router)
    except Exception:
        # A relay never fails the child's own status report.
        _logger.warning(
            "No runner to relay a child's status to: child=%s parent=%s",
            child.id,
            parent.id,
            exc_info=True,
            extra={"session_id": child.id},
        )
        return None
    if client is None:
        return None
    try:
        response = await client.post(
            f"/v1/sessions/{child.id}/events",
            json={"type": "external_session_status", "data": data},
            timeout=_RELAY_TIMEOUT_S,
        )
    except (httpx.HTTPError, ConnectionError):
        _logger.warning(
            "Child status relay did not reach the parent's runner: child=%s parent=%s status=%s",
            child.id,
            parent.id,
            data.get("status"),
            exc_info=True,
            extra={"session_id": child.id},
        )
        return None
    if response.status_code >= 400:
        _logger.warning(
            "Parent's runner refused a child status relay: child=%s parent=%s status=%s http=%s",
            child.id,
            parent.id,
            data.get("status"),
            response.status_code,
            extra={"session_id": child.id},
        )
    return _RunnerForwardResult(status_code=response.status_code, body=response.text)


def _delivered(result: _RunnerForwardResult | None) -> bool:
    # Only a success counts: a refused edge (a 429 or another 4xx) is sent again.
    return result is not None and result.status_code < 400


async def relay_outcome_to_parent(
    child: Conversation,
    conversation_store: ConversationStore,
    runner_router: Any,
    data: dict[str, Any],
) -> None:
    """Relay an outcome the server itself settled (a boot failure, a confirmed stop).

    :param child: The child session.
    :param conversation_store: Store used to read the parent's binding.
    :param runner_router: The server's runner router, or ``None`` in-process.
    :param data: ``external_session_status`` data with its ``turn_outcome``.
    """
    parent = await parent_on_another_runner(child, conversation_store)
    if parent is not None:
        await _relay_turn_end(child, parent, data, runner_router)


async def relay_forwarded_edge(
    child: Conversation,
    parent: Conversation,
    data: dict[str, Any],
    harness: str | None,
    runner_router: Any,
) -> _RunnerForwardResult | None:
    """Relay a forwarder's status edge to the parent's runner.

    :param child: The child the edge is about.
    :param parent: Its parent, on another runner.
    :param data: The edge's ``external_session_status`` data.
    :param harness: The child's harness, e.g. ``"claude-native"``.
    :param runner_router: The server's runner router, or ``None`` in-process.
    :returns: The parent's runner's answer to a turn's end, which the
        forwarder's retry follows; ``None`` when the child's runner's answer
        stands (a start, an edge with no outcome, or a parent's runner that
        is away, to which the end is retried from here instead).
    """
    relayed = forwarded_status_for_parent(data, harness)
    if relayed is None:
        return None
    result = await relay_to_parent_runner(child, parent, relayed, runner_router)
    if relayed["status"] not in ("idle", "failed"):
        return None
    if result is None:
        _retry_in_background(child, parent, relayed, runner_router)
    return result


async def _relay_turn_end(
    child: Conversation, parent: Conversation, data: dict[str, Any], runner_router: Any
) -> None:
    """Relay a turn's end, retrying in the background until the parent's runner takes it."""
    if not _delivered(await relay_to_parent_runner(child, parent, data, runner_router)):
        _retry_in_background(child, parent, data, runner_router)


def _retry_in_background(
    child: Conversation, parent: Conversation, data: dict[str, Any], runner_router: Any
) -> None:
    async def _retry() -> None:
        for delay in _TERMINAL_RETRY_DELAYS_S:
            await asyncio.sleep(delay)
            if _delivered(await relay_to_parent_runner(child, parent, data, runner_router)):
                return
        _logger.warning(
            "Gave up relaying a child's turn end; restart recovery delivers it: child=%s",
            child.id,
            extra={"session_id": child.id},
        )

    task = asyncio.create_task(_retry())
    _retry_tasks.add(task)
    task.add_done_callback(_retry_tasks.discard)


class RunnerStatusRelay:
    """Relays one session's runner-stream status edges to its parent's runner.

    One per relay connection. The session is read once, at its first status
    edge; a session that is not a child on another account relays nothing.

    :param session_id: The session whose runner stream is relayed.
    :param conversation_store: Store used to read the session and its parent.
    """

    def __init__(self, session_id: str, conversation_store: ConversationStore) -> None:
        self._session_id = session_id
        self._store = conversation_store
        self._checked = False
        self._child: Conversation | None = None
        self._harness: str | None = None
        # A turn's end is relayed once, though ``waiting`` and ``idle`` both follow it.
        self._ended_response_id: str | None = None
        # The busy status last relayed, so a pane's repeated busy edges post once.
        self._relayed_busy: str | None = None

    def on_turn_start(self) -> None:
        """Note that the child's runner started a response for a new message.

        Each message is a new dispatch in the parent's runner, which needs its own
        start. A Claude pane need not report idle between turns (its turn end
        comes from the forwarder), so the next busy edge is relayed again.
        """
        self._relayed_busy = None

    async def on_status(
        self,
        event: dict[str, Any],
        *,
        turn_end: str | None,
        response_id: str | None,
    ) -> None:
        """Relay one ``session.status`` edge when the parent's runner needs it.

        Never raises: a turn's end the parent's runner does not take is
        retried in the background, then left to restart recovery.

        :param event: The runner's ``session.status`` event.
        :param turn_end: See :func:`runner_status_for_parent`.
        :param response_id: See :func:`runner_status_for_parent`.
        """
        try:
            await self._relay(event, turn_end=turn_end, response_id=response_id)
        except Exception:
            _logger.warning(
                "Child status relay failed for session=%s",
                self._session_id,
                exc_info=True,
                extra={"session_id": self._session_id},
            )

    async def _relay(
        self, event: dict[str, Any], *, turn_end: str | None, response_id: str | None
    ) -> None:
        if not self._checked:
            child = await asyncio.to_thread(self._store.get_conversation, self._session_id)
            self._checked = True
            if child is not None and runs_in_own_account_runner(child):
                from omnigent.server.routes._sessions.orchestration import _native_pane_harness

                self._child = child
                self._harness = await asyncio.to_thread(_native_pane_harness, child)
        child = self._child
        if child is None:
            return
        ends_turn = event.get("status") in ("idle", "waiting", "failed")
        if ends_turn and turn_end is not None and response_id is not None:
            if response_id == self._ended_response_id:
                turn_end = None
            else:
                self._ended_response_id = response_id
        data = runner_status_for_parent(
            event, harness=self._harness, turn_end=turn_end, response_id=response_id
        )
        busy = data is not None and data["status"] in ("running", "waiting")
        if busy and data is not None and data["status"] == self._relayed_busy:
            return
        if not busy and event.get("status") in ("idle", "failed", "waiting"):
            self._relayed_busy = None
        if data is None:
            return
        parent = await parent_on_another_runner(child, self._store)
        if parent is None:
            return
        from omnigent.runtime import get_runner_router

        if busy:
            result = await relay_to_parent_runner(child, parent, data, get_runner_router())
            if _delivered(result):
                self._relayed_busy = data["status"]
            return
        data = await self._with_turn_output(child, data, response_id)
        await _relay_turn_end(child, parent, data, get_runner_router())

    async def _with_turn_output(
        self, child: Conversation, data: dict[str, Any], response_id: str | None
    ) -> dict[str, Any]:
        """Attach the output of the turn that ended, never an earlier turn's."""
        from omnigent.server.routes._sessions.helpers import _latest_assistant_text_from_store
        from omnigent.server.routes._sessions.orchestration import (
            _enrich_terminal_status_with_subagent_output,
        )

        if data.get("turn_outcome") == "completed" and response_id:
            text = await asyncio.to_thread(
                _latest_assistant_text_from_store,
                self._store,
                child.id,
                response_id=response_id,
            )
            data = {**data, "output": text or ""}
        return await _enrich_terminal_status_with_subagent_output(
            data, data["status"], child.id, self._store
        )

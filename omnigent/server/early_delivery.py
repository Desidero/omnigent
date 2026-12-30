"""Messages answered before their session is awake; this server then finishes delivering them."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable, Collection, Coroutine, Iterable
from typing import Any, TypeVar

_logger = logging.getLogger(__name__)

_T = TypeVar("_T")

# A session that is awake usually takes the message within this, and is then answered in full.
ANSWER_AFTER_S = 1.0
# A runner reports that it started on a message separately from taking it, by then at the latest.
SHOWN_WITHIN_S = 15.0
_TAKEN_KEPT_S = 600.0
# How long a stopping server waits for failures it is writing down.
_RECORD_DRAIN_S = 10.0

# Deliveries this server is making, by session, oldest first.
_deliveries: dict[str, dict[asyncio.Task[Any], EarlyDelivery]] = {}
# Named messages their runner took, by session: when, and the pending id in a terminal session.
_taken: dict[str, dict[str, tuple[float, object]]] = {}
# Failures being written down. Never cancelled: nothing else would tell of them.
_records: set[asyncio.Task[Any]] = set()


async def _record(writing: Coroutine[Any, Any, _T]) -> _T:
    """Write a failure down to its end, even when the delivery is cancelled meanwhile."""
    record = asyncio.create_task(writing)
    _records.add(record)
    record.add_done_callback(_records.discard)
    return await asyncio.shield(record)


class EarlyDelivery:
    """One message whose sender is not kept waiting for the session to wake."""

    def __init__(self, ahead: Iterable[asyncio.Task[Any]] = (), name: str | None = None) -> None:
        # What the sender calls it: the id of the space action it brings.
        self.name = name
        # Deliveries to the session registered before this one; they go first.
        self.ahead = tuple(ahead)
        # Every check has passed: only waking the session and delivering are left.
        self.accepted = asyncio.Event()
        # The message may have reached the session from here on.
        self.handed_over = False
        # A refusal is being saved with its message, so there is nothing left to record.
        self.settled = False


async def settle(delivery: EarlyDelivery | None, writing: Coroutine[Any, Any, _T]) -> _T:
    """Save a refused message with its reason, to the end if *delivery* is cancelled meanwhile."""
    if delivery is None:
        return await writing
    delivery.settled = True
    return await _record(writing)


def deliveries_under_way(session_id: str) -> tuple[asyncio.Task[Any], ...]:
    """The deliveries a message sent to the session now has to wait for."""
    return tuple(_deliveries.get(session_id, ()))


def unstarted_names(session_id: str, parked: Collection[str]) -> frozenset[str]:
    """The named messages the session shows no sign of yet, so its state is from before them.

    *parked* are the ids of messages waiting in a terminal session's input.
    """
    names = {delivery.name for delivery in tuple(_deliveries.get(session_id, {}).values())}
    now = time.monotonic()
    for name, (since, pending_id) in tuple(_taken.get(session_id, {}).items()):
        if now - since < SHOWN_WITHIN_S or pending_id in parked:
            names.add(name)
    return frozenset(name for name in names if name is not None)


def _keep_taken(session_id: str, name: str, pending_id: object) -> None:
    """Remember a message its runner took until the session shows it, or for ten minutes."""
    taken = _taken.setdefault(session_id, {})
    taken[name] = (time.monotonic(), pending_id)

    def forget() -> None:
        taken.pop(name, None)
        if not taken and _taken.get(session_id) is taken:
            del _taken[session_id]

    asyncio.get_running_loop().call_later(_TAKEN_KEPT_S, forget)


async def deliver_with_early_answer(
    session_id: str,
    deliver: Callable[[EarlyDelivery, contextlib.ExitStack], Awaitable[dict[str, bool | str]]],
    record_failure: Callable[[EarlyDelivery], Coroutine[Any, Any, None]],
    name: str | None = None,
) -> dict[str, bool | str]:
    """Run *deliver*, answering before it ends once its message is accepted.

    What it refuses before that is raised as usual. After an early answer nobody hears an
    error, so *record_failure* leaves it in the session. The ``ExitStack`` given to *deliver*
    stays open until then.
    """
    # Taken before this delivery is listed, so two of them never wait for each other.
    delivery = EarlyDelivery(deliveries_under_way(session_id), name)
    answered = False

    async def run() -> dict[str, bool | str]:
        with contextlib.ExitStack() as in_flight:
            try:
                result = await deliver(delivery, in_flight)
                if name is not None and delivery.handed_over and not result.get("rejected"):
                    _keep_taken(session_id, name, result.get("pending_id"))
                return result
            except (Exception, asyncio.CancelledError) as exc:
                if not answered or not delivery.accepted.is_set():
                    raise
                _logger.warning(
                    "A message answered early was not delivered to session %s",
                    session_id,
                    exc_info=exc,
                    extra={"session_id": session_id},
                )
                if not delivery.settled:
                    await _record(record_failure(delivery))
                return {"queued": False}

    task = asyncio.create_task(run())
    _deliveries.setdefault(session_id, {})[task] = delivery

    def finished(done: asyncio.Task[Any]) -> None:
        remaining = _deliveries[session_id]
        del remaining[done]
        if not remaining:
            del _deliveries[session_id]
        if answered and not done.cancelled() and (error := done.exception()) is not None:
            _logger.error(
                "A message to session %s failed with nobody to tell",
                session_id,
                exc_info=error,
                extra={"session_id": session_id},
            )

    task.add_done_callback(finished)
    accepted = asyncio.create_task(delivery.accepted.wait())
    try:
        await asyncio.wait({task, accepted}, return_when=asyncio.FIRST_COMPLETED)
        if not task.done():
            await asyncio.wait({task}, timeout=ANSWER_AFTER_S)
    except asyncio.CancelledError:
        answered = True  # The sender is gone; the delivery goes on.
        raise
    finally:
        accepted.cancel()
    if task.done():
        return task.result()
    answered = True
    return {"queued": True, "waking": True}


async def finish_early_deliveries(drain_s: float = 2.0) -> None:
    """Before this server stops: let deliveries end, and write the rest down as failed."""
    tasks = [task for deliveries in _deliveries.values() for task in deliveries]
    if tasks:
        _done, pending = await asyncio.wait(tasks, timeout=drain_s)
        for task in pending:
            task.cancel()
        if pending:
            # Long enough for each to start its record; the records are waited for below.
            await asyncio.wait(pending, timeout=drain_s)
    if _records:
        await asyncio.wait(set(_records), timeout=_RECORD_DRAIN_S)

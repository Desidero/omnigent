"""Tell a session how the independent sessions it created are doing.

A creator's message to a session it created, or that creation with a first task, opens a
request: a server-owned label on the creator, one per worker. While any is open, one
hidden repeating timer on the creator looks at what its workers are doing *now*, and
:data:`_PHASES` says which of it the creator hears, when, and what that closes. Behavior
and limits are described under "Notices to a creator" in ``README.md``.
"""

from __future__ import annotations

import contextlib
import dataclasses
import json
import logging
import time
import uuid
from itertools import batched
from typing import TYPE_CHECKING, NamedTuple

from omnigent.errors import OmnigentError, StaleCursorError
from omnigent.server.scheduled.schedule import timer_rule
from omnigent.stores.conversation_store import (
    CREATED_BY_SESSION_LABEL_KEY,
    SIDE_CHAT_LABEL_KEY,
    WORKER_REQUEST_LABEL_PREFIX,
)
from omnigent.util.uuid import normalize_uuid

if TYPE_CHECKING:
    from collections.abc import Callable

    from omnigent.entities import Conversation, ScheduledTask
    from omnigent.stores.conversation_store import ConversationStore
    from omnigent.stores.scheduled_task_store import ScheduledTaskStore

_logger = logging.getLogger(__name__)

# How long a worker must stay at rest before its creator hears of it.
SETTLE_SECONDS = 60
# News a creator couldn't be sent for this long is dropped.
GIVE_UP_SECONDS = 24 * 60 * 60
# The next look: after something changed, while nothing does, and at an unreachable creator.
SOON_SECONDS, SLOW_SECONDS = 15, 5 * 60
_SOON, _SLOW, _RARE = (timer_rule(n, repeat=True) for n in (SOON_SECONDS, SLOW_SECONDS, 30 * 60))
_MAX_LINES, _MAX_TITLE_CHARS = 50, 100

EVENTS = frozenset({"turn.completed", "turn.failed", "input.requested"})
_NAME = "Worker check"
_HEADER = "[System: update on sessions you created]"
_FOOTER = "Read one with sys_session_get_history. This message needs no answer."
_UNSTARTED = "has not started your request. Don't resend it; you will hear when it finishes."
_PENDING = "ended its turn, but its work, a timer, a watch or a message is still pending."
_LATER = " You will hear when it comes to rest, unless it has written to you by then."

# What a worker can be doing about a request: what its creator hears, after how many seconds.
# A line is told once per request, but a new failure or question again. Only rest closes the
# request, silently if the worker wrote to its creator, and a failure nothing followed.
_PHASES = {
    "queued": (_UNSTARTED, 15 * 60),
    "working": ("", 0),
    "asks": ("waits for a person's answer or approval.", 2 * 60),
    "held": (_PENDING + _LATER, 30 * 60),
    "failed": ("failed.", 0),
    "rest": ("ended its turn and has been idle since.", SETTLE_SECONDS),
}


def is_creator_check(task: ScheduledTask) -> bool:
    """Whether the task is the timer this module saves. Agent and loop timers use other names."""
    return task.kind == "timer" and task.name == _NAME


def _open_requests(creator: Conversation) -> dict[str, str]:
    prefix = WORKER_REQUEST_LABEL_PREFIX
    return {k.removeprefix(prefix): v for k, v in creator.labels.items() if k.startswith(prefix)}


def drop_requests(conversations: ConversationStore, creator: Conversation) -> None:
    """Forget what a creator that can't be told anymore was waiting for."""
    for worker_id in _open_requests(creator):
        conversations.delete_label(creator.id, WORKER_REQUEST_LABEL_PREFIX + worker_id)


class _Request(NamedTuple):
    """An open request, as its label's value holds it."""

    # Precise enough to tell requests apart, so settling one never closes a newer one.
    opened_at: float
    phase: str
    since: int
    # When work was first seen to outlast a turn; a worker that wakes itself can't move it.
    held_at: int = 0
    # The worker's newest item before the request: what follows it shows a start.
    last_item: str = "-"
    # Phases the creator was told of, and "reported" once the worker wrote to it.
    told: frozenset[str] = frozenset()
    # The last failure or question, so a replayed one is no news.
    seen: str = "-"

    @classmethod
    def parse(cls, value: str) -> _Request | None:
        try:
            opened_at, phase, since, held_at, item, told, seen = value.split(" ")
            times = float(opened_at), phase, int(since), int(held_at)
            request = cls(*times, item, frozenset(told.split(",")), seen)
        except ValueError:
            return None
        return request if phase in _PHASES else None

    def __str__(self) -> str:
        told = ",".join(sorted(self.told))
        times = f"{self.opened_at:.6f} {self.phase} {self.since} {self.held_at}"
        return f"{times} {self.last_item} {told} {self.seen}"

    def after(self, event_type: str, occurrence: str, now: int) -> _Request:
        """The request once an event of its worker is known."""
        if event_type == "turn.completed":
            return self._replace(since=now) if self.phase == "rest" else self
        seen = "".join(occurrence.split())[:100]
        if seen == self.seen:
            return self
        if event_type == "input.requested":
            since = now if self.phase == "asks" else self.since
            return self._replace(seen=seen, since=since, told=self.told - {"asks"})
        # Kept here because the session's next turn clears its own failure.
        return self._replace(phase="failed", since=now, seen=seen, told=self.told - {"failed"})

    def reported(self, sent_at: float) -> _Request:
        """The request once its worker wrote to the creator; that can't answer a later one."""
        return self._replace(told=self.told | {"reported"}) if self.opened_at < sent_at else self

    def enter(self, phase: str, now: int) -> _Request:
        if phase == self.phase:
            return self
        # A failure stays told until another turn runs, whatever is pending meanwhile.
        over = {"working": {"asks", "failed"}, "asks": set()}.get(phase, {"asks"})
        held_at = self.held_at or (now if phase == "held" else 0)
        return self._replace(phase=phase, since=now, held_at=held_at, told=self.told - over)

    def news(self, updated_at: int, now: int) -> str | None:
        """What to tell the creator now, or ``""``; ``None`` closes the request unsaid.

        :param updated_at: When the worker's session last changed.
        """
        line, after = _PHASES[self.phase]
        since = {"held": self.held_at, "rest": max(self.since, updated_at)}
        waited = now - since.get(self.phase, self.since)
        if self.phase == "failed" and "failed" in self.told:
            return None if waited >= SETTLE_SECONDS else ""
        # A failed worker may never come to rest, so that isn't promised.
        known = self.phase in self.told or (self.phase == "held" and "failed" in self.told)
        if known or waited < after:
            return ""
        return None if self.phase == "rest" and "reported" in self.told else line

    def heard(self, now: _Request) -> _Request:
        """The request as it is *now*, its creator having been told of this one."""
        same = (now.opened_at, now.seen) == (self.opened_at, self.seen)
        return now._replace(told=now.told | {self.phase}) if same else now


class Notice(NamedTuple):
    """What one wake tells the creator."""

    task: ScheduledTask
    # Each worker's request, as it is told.
    told: dict[str, _Request]


@dataclasses.dataclass(frozen=True)
class WorkerNotices:
    """Opens, follows and settles creators' requests."""

    tasks: ScheduledTaskStore
    conversations: ConversationStore

    def can_tell(self, creator_id: str) -> bool:
        """Whether a session can be told about sessions it created."""
        creator = self.conversations.get_conversation(creator_id)
        if creator is None or creator.agent_id is None:
            return False
        # A sub-agent or side chat runs on another session's runner, which a timer can't start.
        return creator.parent_conversation_id is None and SIDE_CHAT_LABEL_KEY not in creator.labels

    def sending(self, target_id: str) -> Callable[[str], None]:
        """To be called with the sender once the message now sent to a session is accepted."""
        newest = self.conversations.list_items(target_id, limit=1, order="desc").data
        sent_at, last_item = time.time(), newest[0].id if newest else "-"
        return lambda source_id: self._accepted(source_id, target_id, sent_at, last_item)

    def _accepted(self, source_id: str, target_id: str, sent_at: float, last_item: str) -> None:
        """Open a request with its creator's message, or note the worker's own report."""
        source_id, target_id = (normalize_uuid(id) or "" for id in (source_id, target_id))
        try:
            if self._label(target_id, CREATED_BY_SESSION_LABEL_KEY) == source_id:
                self._open(source_id, target_id, sent_at, last_item)
            elif self._label(source_id, CREATED_BY_SESSION_LABEL_KEY) == target_id:
                self._change(target_id, source_id, lambda request: request.reported(sent_at))
        except Exception:
            # The message itself was delivered.
            _logger.exception("Could not follow a message from %s to %s", source_id, target_id)

    def observe(self, event_type: str, occurrence: str, worker_id: str) -> None:
        """Have the creator of a worker with an open request look soon."""
        creator_id = self._label(worker_id, CREATED_BY_SESSION_LABEL_KEY)
        if creator_id is not None and self._change(
            creator_id, worker_id, lambda old: old.after(event_type, occurrence, int(time.time()))
        ):
            self._look_soon(creator_id)

    def check(self, task: ScheduledTask) -> Notice | None:
        """What *task*'s creator should hear now, moving its requests and timer along.

        Made once before the creator is woken, and again right before sending, since waking
        it can take minutes; the second time *task* is the first notice's.
        """
        creator_id = str(task.session_id)
        # First, so a change that arrives during this look still brings the next one forward.
        timer = self.tasks.update(task.id, rrule=_SLOW)
        creator = self.conversations.get_conversation(creator_id)
        if creator is None or creator.archived:
            return None
        # The timer acts for its own owner only; a new one's next request gets another.
        requests = _open_requests(creator) if self._owner(creator_id) == task.user_id else {}
        if not requests:
            # Refused if a request opened since then: that one needs the timer.
            with contextlib.suppress(OmnigentError):
                self.tasks.update(task.id, state="paused", expected_schedule=timer)
            return None
        workers = self.conversations.get_conversations(list(requests))
        held, read = self._going(workers, task), self.conversations.sessions_with_pending_inputs
        pending = {id for page in batched(workers, 200) for id in read([*page])}
        now, soon = int(time.time()), False
        lines: list[str] = []
        told: dict[str, _Request] = {}
        for worker_id, value in sorted(requests.items()):
            worker, request, news = workers.get(worker_id), _Request.parse(value), None
            if worker is not None and not worker.archived and request is not None:
                phase = self._phase(worker, request, worker_id in pending, worker_id in held)
                request = request.enter(phase, now)
                before, value = value, str(request)
                if value != before and not self._swap(creator_id, worker_id, before, value):
                    soon = True
                    continue
                news = request.news(worker.updated_at, now)
                if news and self._owner(worker_id) != task.user_id:
                    news = None
            if worker is None or request is None or news is None:
                self._swap(creator_id, worker_id, value, None)
                continue
            # What is due within minutes isn't left to the next slow look.
            due = {"asks", "failed", "rest"} - (request.told & {"asks"})
            soon |= bool(news) or request.phase in due
            if news and len(lines) < _MAX_LINES:
                title = json.dumps(" ".join((worker.title or "").split())[:_MAX_TITLE_CHARS])
                lines.append(f"- session {worker_id}, titled {title}: {news}")
                told[worker_id] = request
        text = "\n".join([_HEADER, *lines, _FOOTER])
        if task.prompt not in (_HEADER, text):
            # The look right before sending: the input policy saw other text, so ask it again.
            soon, lines = True, []
        if soon:
            self.tasks.update(task.id, rrule=_SOON)
        return Notice(dataclasses.replace(task, prompt=text), told) if lines else None

    def settle(self, notice: Notice, *, sent: bool = True) -> None:
        """Mark what the creator was told, or try later, for a day, if it can't be reached."""
        creator_id, expired = str(notice.task.session_id), time.time() - GIVE_UP_SECONDS
        for worker_id, request in notice.told.items():
            if sent and request.phase != "rest":
                self._change(creator_id, worker_id, request.heard)
            elif sent or request.since <= expired:
                # One that changed meanwhile stays as it is.
                self._swap(creator_id, worker_id, str(request), None)
        if not sent:
            self.tasks.update(notice.task.id, rrule=_RARE)

    def _label(self, session_id: str, key: str) -> str | None:
        return self.conversations.get_labels(session_id, (key,)).get(key)

    def _owner(self, session_id: str) -> str | None:
        return self.conversations.get_session_owner(session_id, owner_only=True)

    def _phase(self, worker: Conversation, request: _Request, pending: bool, held: bool) -> str:
        """What *worker* is doing about *request*: one of :data:`_PHASES`."""
        from omnigent.server.routes._sessions.helpers import _session_status_from_cache
        from omnigent.server.scheduled.fire import _session_awaits_answer

        if request.phase == "failed" and "failed" not in request.told:
            return "failed"
        if _session_awaits_answer(worker):
            return "asks"
        status = _session_status_from_cache(worker.id, worker.live_status)
        if request.phase == "queued" and (
            # A failure from before the request isn't about it.
            pending or (status != "running" and not self._answered(worker.id, request.last_item))
        ):
            return "queued"
        if status == "running":
            return "working"
        if status == "failed" and not pending and not (held and "failed" in request.told):
            return "failed"
        return "held" if held or pending else "rest"

    def _answered(self, worker_id: str, last_item: str) -> bool:
        """Whether the worker's agent wrote anything after *last_item*."""
        after = None if last_item == "-" else last_item
        try:
            items = self.conversations.list_items(worker_id, limit=20, after=after).data
        except StaleCursorError:
            # Its history was rewritten since.
            return True
        return any(getattr(item.data, "role", None) != "user" for item in items)

    def _going(self, workers: dict[str, Conversation], task: ScheduledTask) -> set[str]:
        """Workers whose background work, sub-agents, own workers or own wakes are pending."""
        children = self.conversations.list_child_conversation_ids_by_parent(list(workers))
        helpers = [child for ids in children.values() for child in ids]
        activity = self.conversations.get_session_activity(helpers).items()
        busy = {id for id, child in activity if child.live_status in ("running", "waiting")}
        # Only wakes a session set for itself; a recurring automation is no part of a request.
        wakes = self.tasks.list(owner_user_id=task.user_id, kinds=("timer", "reminder"))
        # A one-shot timer is completed while its wake is on the way, then deleted.
        due = {("timer", "active"), ("timer", "completed"), ("reminder", "active")}
        waking = {w.session_id for w in wakes if (w.kind, w.state) in due and w.name != _NAME}
        return {
            id
            for id, worker in workers.items()
            if worker.background_work_running
            or id in waking
            or _open_requests(worker)
            or not busy.isdisjoint(children.get(id, ()))
        }

    def _swap(self, creator_id: str, worker_id: str, before: str, after: str | None) -> bool:
        key = WORKER_REQUEST_LABEL_PREFIX + worker_id
        return self.conversations.replace_label_if(creator_id, key, expected=before, value=after)

    def _change(
        self, creator_id: str, worker_id: str, change: Callable[[_Request], _Request]
    ) -> bool:
        """Change an open request, whatever else writes it; whether there was one."""
        for _ in range(3):
            value = self._label(creator_id, WORKER_REQUEST_LABEL_PREFIX + worker_id) or ""
            request = _Request.parse(value)
            if request is None:
                return False
            after = change(request)
            if after == request or self._swap(creator_id, worker_id, value, str(after)):
                break
        return True

    def _open(self, creator_id: str, worker_id: str, sent_at: float, last_item: str) -> None:
        if not self.can_tell(creator_id):
            return
        key = WORKER_REQUEST_LABEL_PREFIX + worker_id
        request = _Request(sent_at, "queued", int(sent_at), last_item=last_item)
        before = _Request.parse(self._label(creator_id, key) or "")
        if before is not None:
            # A question that is still open is the same one.
            request = request._replace(told=before.told & {"asks"}, seen=before.seen)
        self.conversations.set_labels(creator_id, {key: str(request)})
        self._look_soon(creator_id)

    def _look_soon(self, creator_id: str) -> None:
        """Bring the creator's next look forward, saving its timer if it has none."""
        owner = self._owner(creator_id)
        task_id = uuid.uuid5(uuid.NAMESPACE_URL, f"omnigent-worker-check:{creator_id}:{owner}").hex
        if self.tasks.update(task_id, rrule=_SOON, state="active") is not None:
            return
        creator = self.conversations.get_conversation(creator_id)
        if creator is None or creator.agent_id is None:
            return
        self.tasks.create(
            task_id,
            _NAME,
            _HEADER,
            _SOON,
            owner,
            creator.agent_id,
            "UTC",
            session_mode="continue",
            session_id=creator_id,
            host_id=creator.host_id,
            first_run_at=int(time.time()) + SOON_SECONDS,
            kind="timer",
        )

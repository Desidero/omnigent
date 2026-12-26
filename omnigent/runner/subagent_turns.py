"""Whose a sub-agent's turns are, and which of their ends its parent still has to get.

A parent sends a child a dispatch. The child answers it, and may then go on by itself when
its own sub-agent, timer or command finishes; those later results belong to the dispatch
too. A turn a person or another session prompts does not, nor does what it leads to.
"""

from __future__ import annotations

import asyncio
import dataclasses
import enum

# Enough turn ends to recognize a delayed replay of one.
_MAX_SEEN_TURNS = 64
# A receipt whose write may or may not have reached the server.
_UNKNOWN_RECEIPT = "?"


class TurnVerdict(enum.Enum):
    """What the end of a turn means for the parent."""

    DELIVER = "deliver"
    # The child has something running that may start another turn; a newer result replaces it.
    HOLD = "hold"
    # Someone else's turn, or an interrupted one after a result.
    IGNORE = "ignore"
    REPLAY = "replay"


@dataclasses.dataclass
class _Receipt:
    """What the server holds as the parent's read receipt; one writer at a time.

    :param stored: The last value written, or ``None`` before the first write.
    """

    stored: str | None = None
    lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)

    def start_write(self) -> None:
        """Whether a write reaches the server is unknown until it answers."""
        self.stored = _UNKNOWN_RECEIPT


@dataclasses.dataclass
class ChildTurns:
    """One child's turns, as its parent's current dispatch sees them.

    :param work_id: The current dispatch, e.g. ``"subagent_a1b2c3d4e5f6"``.
    :param seen: Outcome of every turn end reported for the child, by turn id, including
        those that were not the parent's and those of earlier dispatches.
    :param receipt: The parent's read receipt, shared by the child's dispatches.
    :param owed: The turn the dispatch itself prompted has not ended yet.
    :param answer_turn: The turn that took the dispatch's prompt, if the harness names it.
    :param resumes: Turns the child starts by itself still belong to the dispatch.
    :param taken_over: Someone else prompted the child since the dispatch's last result,
        so a cancelled dispatch can't be corrected any more.
    :param results: How many results the dispatch has had.
    :param result_turn: The turn whose result the parent gets, if it has an id.
    :param held_since: Unix time since when a result is held, or ``None``.
    :param read: The parent has read the newest result.
    """

    work_id: str
    seen: dict[str, str] = dataclasses.field(default_factory=dict)
    receipt: _Receipt = dataclasses.field(default_factory=_Receipt)
    owed: bool = True
    answer_turn: str | None = None
    resumes: bool = True
    taken_over: bool = False
    results: int = 0
    result_turn: str | None = None
    held_since: float | None = None
    read: bool = False

    def next_dispatch(self, work_id: str) -> ChildTurns:
        """The record of a newer dispatch, which still recognizes this one's turn ends."""
        return ChildTurns(work_id=work_id, seen=self.seen, receipt=self.receipt)

    def take(
        self,
        turn_id: str,
        status: str,
        *,
        now: float,
        prompted: bool | None = None,
        took_input: bool = False,
        background_work: bool = False,
    ) -> TurnVerdict:
        """
        Take the end of a turn and decide what the parent gets of it.

        :param turn_id: The same for every report of this end, e.g. ``"hook:12:3456"``.
        :param status: ``"completed"``, ``"failed"`` or ``"cancelled"``.
        :param now: Unix time, e.g. ``1700000000.0``.
        :param prompted: Whether input sent to the child started the turn; ``None`` when
            the harness can't tell.
        :param took_input: Whether input sent to the child joined a turn it had started
            by itself.
        :param background_work: Whether a command the child started still runs.
        """
        if (known := self.seen.get(turn_id)) is not None:
            # A turn first taken for finished may turn out to have failed.
            if (known, status) == ("completed", "failed") and self._has_unread(turn_id):
                self.seen[turn_id] = status
                self.held_since = None
                return TurnVerdict.DELIVER
            return TurnVerdict.REPLAY
        self.note_seen(turn_id, status)
        if prompted and self.results and self.result_turn is None:
            # Recovery found the result in the history; this is most likely the turn it is from.
            self.result_turn = turn_id
            return TurnVerdict.REPLAY
        answers = self.owed and (
            turn_id == self.answer_turn
            if self.answer_turn is not None
            else prompted is not False or took_input
        )
        if status == "cancelled" and self.results:
            self.held_since = None
            self.owed = self.owed and not answers
            return TurnVerdict.IGNORE
        if not answers and not (prompted is False and self.resumes):
            if prompted:
                self.note_prompted()
            return TurnVerdict.IGNORE
        self.owed = self.owed and not answers
        self.resumes, self.taken_over = status != "cancelled", False
        holds = background_work and prompted is False and status == "completed" and self.results
        self.held_since = (self.held_since or now) if holds else None
        self.results += 1
        self.result_turn = turn_id
        self.read = False
        return TurnVerdict.HOLD if holds else TurnVerdict.DELIVER

    def note_seen(self, turn_id: str, status: str) -> None:
        """Recognize *turn_id* from now on, whatever becomes of its result."""
        self.seen[turn_id] = status
        while len(self.seen) > _MAX_SEEN_TURNS:
            del self.seen[next(iter(self.seen))]

    def take_unnamed(self, status: str, *, turn_id: str | None = None) -> None:
        """
        Take a result that is the dispatch's whoever prompted it.

        :param turn_id: Its turn, if known. A harness without turn ids and recovery from
            the child's history don't know it.
        """
        self.owed = False
        self.resumes, self.taken_over = status != "cancelled", False
        self.results += 1
        self.result_turn = turn_id
        self.held_since = None
        self.read = False

    def note_accepted(self, turn_id: str) -> None:
        """The child took the dispatch's prompt into *turn_id*; later input is not it."""
        if self.owed and self.answer_turn is None:
            self.answer_turn = turn_id

    def abandon(self) -> None:
        """The dispatch never reached the child, so nothing of it is left to read."""
        self.owed = False
        self.read = True

    def note_prompted(self) -> None:
        """Someone else prompts the child: what it does from now on is not the parent's."""
        if not self.owed:
            self.resumes, self.taken_over = False, True
            self.held_since = None

    def wanted_receipt(self) -> str | None:
        """
        The receipt to write, or ``None`` if the server's is right.

        The receipt names the dispatch once the parent has read all of it. It is empty while
        a newer result waits, so that a runner that restarts then recovers that one.
        """
        if self.read:
            return self.work_id if self.receipt.stored != self.work_id else None
        return "" if self.receipt.stored in (self.work_id, _UNKNOWN_RECEIPT) else None

    def _has_unread(self, turn_id: str) -> bool:
        return self.result_turn == turn_id and not self.read

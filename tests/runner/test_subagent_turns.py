"""What each turn end of a sub-agent means for its parent."""

from __future__ import annotations

import pytest

from omnigent.runner.subagent_turns import ChildTurns, TurnVerdict

_DELIVER, _HOLD = TurnVerdict.DELIVER, TurnVerdict.HOLD
_IGNORE, _REPLAY = TurnVerdict.IGNORE, TurnVerdict.REPLAY
_OWN, _PROMPTED, _UNKNOWN = False, True, None


def _take(
    turns: ChildTurns,
    turn_id: str,
    prompted: bool | None,
    status: str = "completed",
    *,
    running: bool = False,
    now: float = 0,
) -> TurnVerdict:
    return turns.take(turn_id, status, now=now, prompted=prompted, background_work=running)


@pytest.mark.parametrize(
    ("ends", "verdicts"),
    [
        pytest.param(
            [("a", _PROMPTED), ("b", _OWN), ("c", _OWN)],
            [_DELIVER, _DELIVER, _DELIVER],
            id="child-goes-on-by-itself",
        ),
        pytest.param(
            [("a", _PROMPTED), ("b", _PROMPTED), ("c", _OWN)],
            [_DELIVER, _IGNORE, _IGNORE],
            id="someone-else-takes-over",
        ),
        pytest.param(
            [("a", _PROMPTED), ("b", _UNKNOWN), ("c", _OWN)],
            [_DELIVER, _IGNORE, _DELIVER],
            id="unknown-turn-takes-nothing-over",
        ),
        pytest.param(
            [("a", _OWN), ("b", _OWN), ("c", _PROMPTED), ("d", _PROMPTED)],
            [_DELIVER, _DELIVER, _DELIVER, _IGNORE],
            id="answer-follows-turns-already-under-way",
        ),
        pytest.param(
            [("a", _PROMPTED), ("b", _OWN), ("a", _PROMPTED), ("b", _OWN)],
            [_DELIVER, _DELIVER, _REPLAY, _REPLAY],
            id="replays",
        ),
        pytest.param(
            [("a", _PROMPTED), ("b", _PROMPTED), ("b", _PROMPTED)],
            [_DELIVER, _IGNORE, _REPLAY],
            id="replay-of-someone-elses-turn",
        ),
    ],
)
def test_whose_a_turn_is(ends: list[tuple[str, bool | None]], verdicts: list[TurnVerdict]) -> None:
    turns = ChildTurns("subagent_1")
    assert [_take(turns, turn_id, prompted) for turn_id, prompted in ends] == verdicts


def test_prompt_that_joined_a_turn_is_answered_by_it() -> None:
    turns = ChildTurns("subagent_1")
    assert _take(turns, "a", _OWN) is _DELIVER
    verdict = turns.take("b", "completed", now=0, prompted=False, took_input=True)
    assert verdict is _DELIVER
    assert _take(turns, "c", _PROMPTED) is _IGNORE


def test_named_answer_turn_is_told_from_a_persons_under_way() -> None:
    turns = ChildTurns("subagent_1")
    turns.note_accepted("b")
    turns.note_accepted("c")
    assert _take(turns, "a", _UNKNOWN) is _IGNORE
    assert _take(turns, "b", _UNKNOWN) is _DELIVER
    assert _take(turns, "c", _UNKNOWN) is _IGNORE


def test_earlier_turns_never_finish_a_newer_dispatch() -> None:
    first = ChildTurns("subagent_1")
    _take(first, "a", _PROMPTED)
    _take(first, "a person's", _PROMPTED)

    second = first.next_dispatch("subagent_2")

    assert _take(second, "a", _PROMPTED) is _REPLAY
    assert _take(second, "a person's", _PROMPTED) is _REPLAY
    assert _take(second, "b", _PROMPTED) is _DELIVER


def test_turn_found_to_have_failed_replaces_only_its_own_unread_result() -> None:
    turns = ChildTurns("subagent_1")
    _take(turns, "a", _PROMPTED)
    assert _take(turns, "a", _PROMPTED, "failed") is _DELIVER
    assert _take(turns, "a", _PROMPTED, "failed") is _REPLAY

    _take(turns, "b", _OWN)
    assert _take(turns, "a", _PROMPTED, "failed") is _REPLAY
    turns.read = True
    assert _take(turns, "b", _OWN, "failed") is _REPLAY


def test_hold_starts_once_and_a_replay_does_not_touch_it() -> None:
    turns = ChildTurns("subagent_1")
    assert _take(turns, "a", _PROMPTED, running=True, now=1) is _DELIVER
    assert _take(turns, "b", _OWN, running=True, now=2) is _HOLD
    assert _take(turns, "c", _OWN, running=True, now=3) is _HOLD
    assert _take(turns, "b", _OWN, running=True, now=4) is _REPLAY
    assert (turns.held_since, turns.result_turn) == (2, "c")
    assert _take(turns, "d", _OWN, now=5) is _DELIVER
    assert turns.held_since is None


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_someone_elses_turn_ends_a_hold_but_is_not_the_result(status: str) -> None:
    turns = ChildTurns("subagent_1")
    _take(turns, "a", _PROMPTED)
    _take(turns, "b", _OWN, running=True)

    assert _take(turns, "c", _PROMPTED, status, running=True) is _IGNORE
    assert (turns.held_since, turns.result_turn) == (None, "b")


def test_prompted_end_after_a_recovered_result_is_taken_for_that_result() -> None:
    """A later result of the dispatch still arrives; the next prompted turn is someone else's."""
    recovered = ChildTurns("subagent_1")
    recovered.take_unnamed("completed")
    assert _take(recovered, "a", _PROMPTED) is _REPLAY
    assert _take(recovered, "b", _OWN) is _DELIVER
    assert _take(recovered, "c", _PROMPTED) is _IGNORE
    assert _take(recovered, "d", _OWN) is _IGNORE


def test_receipt_is_written_only_when_the_servers_is_wrong() -> None:
    turns = ChildTurns("subagent_1")
    _take(turns, "a", _PROMPTED)
    assert turns.wanted_receipt() is None

    turns.read = True
    assert turns.wanted_receipt() == "subagent_1"
    turns.receipt.stored = "subagent_1"
    assert turns.wanted_receipt() is None

    _take(turns, "b", _OWN)
    assert turns.wanted_receipt() == ""
    turns.receipt.start_write()
    assert turns.wanted_receipt() == ""

    # An older receipt already differs from a newer dispatch.
    turns.receipt.stored = "subagent_1"
    assert turns.next_dispatch("subagent_2").wanted_receipt() is None

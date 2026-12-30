"""How a delivery whose sender may be answered early ends."""

from __future__ import annotations

import asyncio

import pytest

from omnigent.server import early_delivery
from omnigent.server.early_delivery import (
    EarlyDelivery,
    deliver_with_early_answer,
    deliveries_under_way,
    finish_early_deliveries,
    settle,
    unstarted_names,
)


async def test_a_stopping_server_waits_for_a_failure_being_written_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(early_delivery, "ANSWER_AFTER_S", 0.0)
    recording, recorded = asyncio.Event(), []

    async def deliver(delivery: EarlyDelivery, _in_flight: object) -> dict[str, bool | str]:
        delivery.accepted.set()
        await asyncio.sleep(0.01)
        raise ConnectionError("gone")

    async def record(delivery: EarlyDelivery) -> None:
        recording.set()
        await asyncio.sleep(0.1)
        recorded.append(delivery.handed_over)

    assert (await deliver_with_early_answer("s1", deliver, record))["waking"] is True
    await recording.wait()
    await finish_early_deliveries(drain_s=0.01)
    assert recorded == [False]
    assert deliveries_under_way("s1") == ()


@pytest.mark.parametrize("accepted", [True, False])
async def test_a_failure_after_its_sender_is_gone_is_written_down_only_once_accepted(
    accepted: bool,
) -> None:
    """A refusal, such as missing access, must leave nothing in the session."""
    fail, held, recorded = asyncio.Event(), [], []

    async def deliver(delivery: EarlyDelivery, in_flight: object) -> dict[str, bool | str]:
        if accepted:
            delivery.accepted.set()
        in_flight.callback(held.append, "released")  # type: ignore[attr-defined]
        await fail.wait()
        raise ConnectionError("gone")

    async def record(_delivery: EarlyDelivery) -> None:
        assert held == []
        recorded.append(True)

    sender = asyncio.create_task(deliver_with_early_answer("s1", deliver, record))
    await asyncio.sleep(0.01)
    sender.cancel()
    with pytest.raises(asyncio.CancelledError):
        await sender
    fail.set()
    await finish_early_deliveries()
    assert recorded == ([True] if accepted else [])
    assert held == ["released"]


async def test_a_refusal_being_saved_is_finished_and_not_recorded_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(early_delivery, "ANSWER_AFTER_S", 0.0)
    saved: list[str] = []

    async def save_refusal() -> None:
        saved.append("message")
        await asyncio.sleep(0.1)
        saved.append("reason")

    async def deliver(delivery: EarlyDelivery, _in_flight: object) -> dict[str, bool | str]:
        delivery.accepted.set()
        await asyncio.sleep(0.01)
        await settle(delivery, save_refusal())
        return {"queued": True}

    async def record(_delivery: EarlyDelivery) -> None:
        saved.append("again")

    assert (await deliver_with_early_answer("s1", deliver, record))["waking"] is True
    await finish_early_deliveries(drain_s=0.03)
    assert saved == ["message", "reason"]


async def test_a_named_message_is_unstarted_until_its_session_can_show_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A runner reports its start separately from taking a message; a terminal reads it later."""
    hand_over = {name: asyncio.Event() for name in ("a1", "a2", "a3")}

    async def deliver(delivery: EarlyDelivery, _in_flight: object) -> dict[str, bool | str]:
        assert delivery.name is not None
        await hand_over[delivery.name].wait()
        delivery.handed_over = True
        if delivery.name == "a3":
            raise ConnectionError("gone")
        return {"queued": True, "pending_id": f"parked-{delivery.name}"}

    async def record(_delivery: EarlyDelivery) -> None:
        raise AssertionError("its sender hears of it")

    senders = [
        asyncio.create_task(deliver_with_early_answer("s2", deliver, record, name=name))
        for name in hand_over
    ]
    await asyncio.sleep(0.01)
    assert unstarted_names("s2", ()) == {"a1", "a2", "a3"}
    for event in hand_over.values():
        event.set()
    await asyncio.gather(*senders, return_exceptions=True)
    assert unstarted_names("s2", ()) == {"a1", "a2"}
    monkeypatch.setattr(early_delivery, "SHOWN_WITHIN_S", 0.0)
    assert unstarted_names("s2", ("parked-a2",)) == {"a2"}

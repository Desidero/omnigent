"""A sub-agent that carries on after reporting gets each later result to its parent.

The parent reads a result, and the child then starts another turn by itself: its
own sub-agent, timer or background command finished. Those turns belong to the
dispatch the parent sent; a turn someone else prompts does not.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from typing import Any

import httpx
import pytest

from omnigent.inner.executor import NativeTurnAcceptance
from omnigent.runner import create_runner_app, subagent_work
from omnigent.runner.tool_dispatch import (
    _cancel_subagent_task,
    _drain_inbox,
)
from omnigent.spec.types import AgentSpec, ExecutorSpec
from tests._helpers.polling import poll_until_async
from tests.runner.conftest import (
    _FakeProcessManager,
    _NativeBlockingHarnessClient,
    _runner_client,
    _ScriptedHarnessClient,
    _sse,
)
from tests.runner.helpers import NullServerClient

_PARENT = "0a1b2c3d4e5f60718293a4b5c6d7e8f9"
_CHILD = "f9e8d7c6b5a4938271605f4e3d2c1b0a"
_OWN_WAKE = (
    "[System: sub-agent worker/tests finished (completed) — results waiting in inbox. "
    "Call sys_read_inbox to collect.]"
)


class _Server(NullServerClient):
    """Keeps the child's labels and last reply; holds a wake or receipt open on request."""

    def __init__(self) -> None:
        self.labels: dict[str, str] = {}
        self.last_reply = ""
        self.child_status = "completed"
        self.reads_before_failing = 0
        self.failing_reads = 0
        self.stops: list[str] = []
        self.receipts_fail = False
        # Each holds one receipt write open, in the order they arrive.
        self.receipt_gates: list[asyncio.Event] = []
        self.waiting_receipts = 0
        self.wakes: list[dict[str, Any]] = []
        self.receipts: list[str] = []
        self.answered_wakes = 0
        self.wake_gate = asyncio.Event()
        self.wake_gate.set()

    async def get(self, url: str, **kwargs: Any) -> Any:
        del kwargs
        session_id = url.rsplit("/", 1)[-1]
        is_child = session_id == _CHILD
        if is_child and self.reads_before_failing:
            self.reads_before_failing -= 1
        elif is_child and self.failing_reads:
            self.failing_reads -= 1
            return httpx.Response(503)
        body: dict[str, Any] = {
            "id": session_id,
            "agent_id": "ag_worker",
            "parent_session_id": _PARENT if is_child else None,
            "labels": self.labels if is_child else {},
        }
        if session_id == "child_sessions":
            child = {"id": _CHILD, "current_task_status": self.child_status, "labels": self.labels}
            body = {"data": [child], "has_more": False}
        elif session_id == "items":
            reply = [{"type": "output_text", "text": self.last_reply}]
            message = {"type": "message", "role": "assistant", "content": reply}
            body = {"data": [message], "has_more": False}
        return httpx.Response(
            200,
            json=body,
            request=httpx.Request("GET", f"http://server{url}"),
        )

    async def post(self, url: str, **kwargs: Any) -> Any:
        if url.endswith("/policies/evaluate"):
            return httpx.Response(200, json={"result": "POLICY_ACTION_ALLOW"})
        if url == f"/v1/sessions/{_PARENT}/events":
            self.wakes.append(kwargs["json"])
            await self.wake_gate.wait()
            self.answered_wakes += 1
        if url == f"/v1/sessions/{_CHILD}/events":
            self.stops.append(kwargs["json"]["type"])
        return await super().post(url, **kwargs)

    async def patch(self, url: str, **kwargs: Any) -> NullServerClient._Response:
        labels = kwargs.get("json", {}).get("labels", {})
        if url == f"/v1/sessions/{_CHILD}" and "omnigent.subagent.delivered_id" in labels:
            self.waiting_receipts += 1
            if self.receipt_gates:
                await self.receipt_gates.pop(0).wait()
            self.waiting_receipts -= 1
            if self.receipts_fail:
                raise httpx.ConnectError("The server is restarting")
            self.receipts.append(labels["omnigent.subagent.delivered_id"])
        self.labels.update(labels)
        return await super().patch(url, **kwargs)


def _codex_frames(turn_id: str) -> list[str]:
    """Codex says which of its turns took the message."""
    response = {"id": f"resp_{turn_id}", "status": "completed"}
    acceptance = asdict(NativeTurnAcceptance(_CHILD, "thread", turn_id))
    return [
        _sse({"type": "response.created", "response": {"id": response["id"]}}),
        _sse(
            {
                "type": "response.completed",
                "response": response,
                "native_acceptance": acceptance,
            }
        ),
    ]


class _Rig:
    """One dispatched child on a fresh runner app, driven through its events route."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        server: _Server,
        harness: str | None,
        codex: _ScriptedHarnessClient,
    ) -> None:
        self.codex = codex
        self.client = client
        self.server = server
        self.harness = harness
        self.inbox = subagent_work._session_inboxes_ref[_PARENT]
        self._codex_turns = 0
        self.codex_turn = ""

    def dispatch(self) -> subagent_work._SubagentWorkEntry:
        entry = subagent_work.register_subagent_work(
            parent_session_id=_PARENT, child_session_id=_CHILD, agent="worker", title="task"
        )
        self.server.labels[subagent_work.SUBAGENT_DISPATCH_ID_LABEL_KEY] = entry.work_id
        return entry

    async def post(self, body: dict[str, Any], *, refused: bool = False) -> None:
        response = await self.client.post(f"/v1/sessions/{_CHILD}/events", json=body)
        assert response.status_code in ((503,) if refused else (202, 204)), response.text

    async def end_turn(self, *, refused: bool = False, **data: Any) -> None:
        self.server.last_reply = data.get("output", "")
        await self.post(
            {"type": "external_session_status", "data": {"status": "idle", **data}},
            refused=refused,
        )

    async def restart(self) -> None:
        """Lose what the runner keeps in memory and let the parent recover its results."""
        subagent_work.unregister_subagent_work_for_session(_CHILD)
        subagent_work.unregister_subagent_work_for_session(_PARENT)
        subagent_work._subagent_recovery_done.discard(_PARENT)
        while not self.inbox.empty():
            self.inbox.get_nowait()
        await self.state.recover_undrained_subagent_results(_PARENT)

    async def sweep(self) -> None:
        """Run one pass of the runner's periodic sweep, wired as the runner wires it."""
        swept = asyncio.Event()

        async def end_of_pass() -> None:
            await self.state.reconcile_pending_subagent_results()
            swept.set()
            await asyncio.Event().wait()

        sweep = asyncio.create_task(
            subagent_work.run_subagent_launch_reaper(
                interval_s=0,
                mark_terminal=self.state.mark_subagent_terminal_and_wake,
                reconcile_pending=end_of_pass,
                working_dispatches=self.state.working_subagent_dispatches,
                tend_results=self.state.tend_subagent_results,
            )
        )
        try:
            await asyncio.wait_for(swept.wait(), timeout=5)
        finally:
            sweep.cancel()

    async def claude_stop(
        self,
        turn: int,
        output: str,
        *,
        prompted: bool,
        background: int = 0,
        refused: bool = False,
        **data: Any,
    ) -> None:
        await self.end_turn(
            **data,
            refused=refused,
            turn_completed=True,
            completion_id=f"hook:{turn}:{turn}00",
            output=output,
            turn_prompted=prompted,
            background_task_count=background,
        )

    @property
    def state(self) -> Any:
        return self.client._transport.app.state  # type: ignore[attr-defined]

    async def run_turn(
        self, text: str, *, steer: str | None = None, ends: bool = True, **end: Any
    ) -> None:
        """Send *text* to the child, *steer* while its turn runs, and let the turn end."""
        self._codex_turns += 1
        self.codex_turn = f"codex_turn_{self._codex_turns}"
        self.codex._sse_frames = _codex_frames(self.codex_turn)
        for message in [text] if steer is None else [text, steer]:
            if message is steer and self.harness == "codex-native":
                await self.post({"type": "external_session_status", "data": {"status": "running"}})
            await self.post(
                {
                    "type": "message",
                    "role": "user",
                    "agent_id": "ag_worker",
                    "model": "test-agent",
                    "content": [{"type": "input_text", "text": message}],
                }
            )
        await poll_until_async(lambda: _CHILD not in self.state.active_turns, interval_s=0.01)
        if self.harness == "codex-native" and ends:
            await self.end_turn(**{"response_id": self.codex_turn, "output": text, **end})

    async def read_inbox(self) -> int:
        """Drain the parent's inbox as ``sys_read_inbox`` does; return how many results it held."""
        results = self.inbox.qsize()
        await _drain_inbox(
            self.inbox,
            server_client=self.server,  # type: ignore[arg-type]
            conversation_id=_PARENT,
        )
        return results


@asynccontextmanager
async def _rig(harness: str | None = None) -> AsyncIterator[_Rig]:
    """Create the child on this runner with *harness*; without one, only its edges arrive here."""

    async def resolver(agent_id: str, session_id: str | None = None) -> AgentSpec:
        del session_id
        return AgentSpec(
            spec_version=1,
            name=agent_id,
            executor=ExecutorSpec(type="omnigent", config={"harness": harness}),
        )

    ready = asyncio.Event()
    ready.set()
    server = _Server()
    codex = _ScriptedHarnessClient([])
    child = codex if harness == "codex-native" else _NativeBlockingHarnessClient(ready)
    app = create_runner_app(
        process_manager=_FakeProcessManager(child),  # type: ignore[arg-type]
        spec_resolver=resolver,
        server_client=server,  # type: ignore[arg-type]
    )
    subagent_work._session_inboxes_ref[_PARENT] = asyncio.Queue()
    try:
        async with _runner_client(app) as client:
            if harness is not None:
                created = await client.post(
                    "/v1/sessions", json={"session_id": _CHILD, "agent_id": "ag_worker"}
                )
                assert created.status_code == 201, created.text
            yield _Rig(client, server, harness, codex)
    finally:
        server.wake_gate.set()
        subagent_work.unregister_subagent_work_for_session(_CHILD)
        subagent_work.unregister_subagent_work_for_session(_PARENT)
        subagent_work._session_inboxes_ref.pop(_PARENT, None)


@pytest.mark.parametrize("harness", ["openai-agents", "codex-native"])
async def test_child_woken_by_its_own_sub_agent_reports_again(harness: str) -> None:
    """Only the turns its own wakes start are the dispatch's; a person's turn ends that."""
    async with _rig(harness) as rig:
        rig.dispatch()
        await rig.run_turn("Run the tests with a sub-agent.")
        assert await rig.read_inbox() == 1

        await rig.run_turn(_OWN_WAKE)
        assert await rig.read_inbox() == 1
        await rig.run_turn(_OWN_WAKE)
        assert await rig.read_inbox() == 1

        await rig.run_turn("What did you find?")
        assert await rig.read_inbox() == 0
        await rig.run_turn(_OWN_WAKE)
        assert await rig.read_inbox() == 0

        rig.dispatch()
        await rig.run_turn("Now fix them.")
        assert await rig.read_inbox() == 1


async def test_replayed_turn_end_does_not_finish_the_next_dispatch() -> None:
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        second = rig.dispatch()

        await rig.claude_stop(1, "ONE", prompted=True)

        assert rig.inbox.empty()
        assert second.status == "launching"
        await rig.claude_stop(2, "TWO", prompted=True)
        assert rig.inbox.get_nowait()["output"] == "TWO"


async def test_dispatch_sent_during_a_self_resumed_turn_still_gets_its_own_result() -> None:
    """The turn under way ends first and cannot be told apart; the prompted one follows."""
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        rig.dispatch()

        await rig.claude_stop(2, "STILL ON ONE", prompted=False)
        await rig.read_inbox()
        await rig.claude_stop(3, "TWO", prompted=True)

        assert rig.inbox.get_nowait()["output"] == "TWO"
        await rig.claude_stop(4, "A person's answer", prompted=True)
        assert rig.inbox.empty()


async def test_dispatch_whose_prompt_waited_past_the_launch_limit_keeps_its_later_results() -> (
    None
):
    async with _rig("openai-agents") as rig:
        entry = rig.dispatch()
        subagent_work.reap_stalled_subagent_launches(now=entry.created_at + 1000, timeout_s=180)
        assert await rig.read_inbox() == 1

        await rig.run_turn("Run the tests with a sub-agent.")
        assert await rig.read_inbox() == 1
        await rig.run_turn(_OWN_WAKE)
        assert await rig.read_inbox() == 1


async def test_result_during_an_open_wake_request_starts_no_second_wake() -> None:
    """The open wake sends the parent to its inbox, where the newer result waits."""
    async with _rig() as rig:
        rig.dispatch()
        rig.server.wake_gate.clear()
        await rig.claude_stop(1, "ONE", prompted=True)
        await poll_until_async(lambda: rig.server.wakes, interval_s=0.01)
        await rig.read_inbox()

        await rig.claude_stop(2, "TWO", prompted=False)
        # The withdrawn receipt is scheduled along with any wake, so both would be out by now.
        await poll_until_async(lambda: "" in rig.server.receipts, interval_s=0.01)
        assert len(rig.server.wakes) == 1
        assert rig.inbox.qsize() == 1

        rig.server.wake_gate.set()
        await poll_until_async(lambda: rig.server.answered_wakes, interval_s=0.01)
        await rig.read_inbox()
        await rig.claude_stop(3, "THREE", prompted=False)
        await poll_until_async(lambda: len(rig.server.wakes) == 2, interval_s=0.01)


async def test_receipt_is_withdrawn_while_a_newer_result_waits() -> None:
    """A parent that restarts between two results of a dispatch recovers the unread one."""
    async with _rig() as rig:
        entry = rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        assert rig.server.receipts == [entry.work_id]

        await rig.claude_stop(2, "TWO", prompted=False)
        await poll_until_async(lambda: len(rig.server.receipts) == 2, interval_s=0.01)
        labels = {
            "omnigent.subagent.dispatch_id": entry.work_id,
            "omnigent.subagent.delivered_id": rig.server.receipts[-1],
        }
        assert subagent_work.undelivered_subagent_dispatch_id(labels) == entry.work_id

        await rig.read_inbox()
        assert rig.server.receipts[-1] == entry.work_id


async def test_receipt_written_as_a_newer_result_arrives_does_not_cover_it() -> None:
    async with _rig() as rig:
        entry = rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        gate = asyncio.Event()
        rig.server.receipt_gates = [gate]
        read = asyncio.create_task(rig.read_inbox())
        await poll_until_async(lambda: rig.server.waiting_receipts, interval_s=0.01)
        await rig.claude_stop(2, "TWO", prompted=False, background=1)
        gate.set()
        await read

        assert rig.server.receipts == [entry.work_id, ""]


@pytest.mark.parametrize("harness", ["openai-agents", "codex-native"])
async def test_message_during_a_self_resumed_turn_keeps_that_turns_result(harness: str) -> None:
    """Steering the turn does not make its work someone else's; the next turn is theirs."""
    async with _rig(harness) as rig:
        rig.dispatch()
        await rig.run_turn("Run the tests with a sub-agent.")
        assert await rig.read_inbox() == 1

        await rig.run_turn(_OWN_WAKE, steer="Skip the slow ones.")
        await poll_until_async(lambda: rig.inbox.qsize(), interval_s=0.01)
        assert await rig.read_inbox() == 1

        await rig.run_turn("What did you find?")
        assert await rig.read_inbox() == 0


async def _hold_a_second_result(rig: _Rig) -> subagent_work._SubagentWorkEntry:
    """Let the parent read ONE, then end a self-resumed turn that leaves a command running."""
    entry = rig.dispatch()
    await rig.claude_stop(1, "ONE", prompted=True, background=1)
    await rig.read_inbox()
    await poll_until_async(lambda: rig.server.answered_wakes, interval_s=0.01)
    await rig.claude_stop(2, "TWO", prompted=False, background=1)
    await poll_until_async(lambda: "" in rig.server.receipts, interval_s=0.01)
    return entry


def _drain(rig: _Rig) -> list[dict[str, Any]]:
    return [rig.inbox.get_nowait() for _ in range(rig.inbox.qsize())]


def _outputs(rig: _Rig) -> list[str]:
    return [item["output"] for item in _drain(rig)]


async def test_first_result_is_sent_while_background_work_runs() -> None:
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True, background=1)
        assert _outputs(rig) == ["ONE"]
        await poll_until_async(lambda: rig.server.wakes, interval_s=0.01)


async def test_interim_result_waits_and_the_newest_is_sent_after_the_hold(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A command that never ends delays the result by five minutes from the first hold."""
    start = time.time()
    clock = [start]
    monkeypatch.setattr(subagent_work.time, "time", lambda: clock[0])
    async with _rig() as rig:
        await _hold_a_second_result(rig)

        clock[0] = start + 240
        await rig.claude_stop(3, "THREE", prompted=False, background=1)
        await rig.claude_stop(3, "THREE", prompted=False, background=1)
        await rig.sweep()
        assert _outputs(rig) == []
        assert len(rig.server.wakes) == 1
        # A restart now finds the result unread.
        assert rig.server.receipts[-1] == ""

        clock[0] = start + 300 - subagent_work.SUBAGENT_LAUNCH_REAP_INTERVAL_S
        await rig.sweep()
        await rig.sweep()
        assert _outputs(rig) == ["THREE"]
        await poll_until_async(lambda: len(rig.server.wakes) == 2, interval_s=0.01)


@pytest.mark.parametrize(
    ("ending", "expected"),
    [
        ("nothing-running", ["THREE"]),
        ("failed", ["API error"]),
        ("someone-elses-turn", ["TWO"]),
        ("cancelled", ["TWO"]),
        ("question", ["TWO"]),
        ("next-dispatch", ["TWO"]),
        ("child-deleted", ["TWO"]),
    ],
)
async def test_held_result_is_sent_when_its_wait_ends(
    monkeypatch: pytest.MonkeyPatch, ending: str, expected: list[str]
) -> None:
    async with _rig() as rig:
        await _hold_a_second_result(rig)
        assert rig.inbox.empty()

        if ending == "nothing-running":
            await rig.claude_stop(3, "THREE", prompted=False)
        elif ending == "failed":
            await rig.end_turn(
                status="failed",
                completion_id="hook:3:300",
                output="API error",
                turn_prompted=False,
            )
        elif ending == "someone-elses-turn":
            await rig.claude_stop(3, "A person's answer", prompted=True, background=1)
        elif ending == "cancelled":
            await rig.end_turn(turn_outcome="cancelled")
        elif ending == "question":
            monkeypatch.setattr(
                "omnigent.harnesses.claude_native.bridge.fresh_approval_wait_markers",
                lambda session_id: ["question.wait"] if session_id == _CHILD else [],
            )
            await rig.sweep()
        elif ending == "next-dispatch":
            rig.dispatch()
        else:
            assert (await rig.client.delete(f"/v1/sessions/{_CHILD}")).status_code == 200

        if ending != "next-dispatch":  # Sent by the parent, which is therefore awake.
            await poll_until_async(lambda: len(rig.server.wakes) == 2, interval_s=0.01)
        assert _outputs(rig) == expected


async def test_reading_an_earlier_result_does_not_drop_the_held_one() -> None:
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.claude_stop(2, "TWO", prompted=False, background=1)
        assert await rig.read_inbox() == 1

        assert subagent_work.release_held_result(_CHILD) is not None
        assert _outputs(rig) == ["TWO"]


async def test_persons_message_sends_the_held_result_not_their_answer() -> None:
    """Their turn starts on this runner, before its end is reported."""
    async with _rig("codex-native") as rig:
        await _hold_a_second_result(rig)

        await rig.run_turn("Tell me a secret.")

        await poll_until_async(lambda: len(rig.server.wakes) == 2, interval_s=0.01)
        assert _outputs(rig) == ["TWO"]


async def test_codex_turn_typed_in_its_terminal_does_not_replace_the_held_result() -> None:
    """The runner didn't see its prompt, so it can't tell who started it."""
    async with _rig("codex-native") as rig:
        rig.dispatch()
        await rig.run_turn("ONE")
        await rig.read_inbox()
        await rig.run_turn(_OWN_WAKE, output="TWO", background_task_count=1)

        await rig.end_turn(response_id="codex_turn_typed", output="TYPED IN TERMINAL")

        assert subagent_work.release_held_result(_CHILD) is not None
        assert _outputs(rig) == ["TWO"]


async def test_codex_dispatch_is_not_answered_by_a_turn_already_under_way() -> None:
    async with _rig("codex-native") as rig:
        rig.dispatch()
        await rig.run_turn("ONE", response_id="codex_turn_typed", output="TYPED IN TERMINAL")
        assert rig.inbox.empty()

        await rig.end_turn(response_id=rig.codex_turn, output="ONE")
        assert _outputs(rig) == ["ONE"]


async def test_persons_failed_turn_does_not_replace_an_unread_result() -> None:
    async with _rig("codex-native") as rig:
        rig.dispatch()
        await rig.run_turn("ONE")

        await rig.run_turn("Tell me a secret.", status="failed", output="Theirs")

        assert _outputs(rig) == ["ONE"]


async def test_late_replays_do_not_replace_a_newer_result() -> None:
    async with _rig() as rig:
        await _hold_a_second_result(rig)
        await rig.claude_stop(3, "THREE", prompted=False, background=1)
        await rig.claude_stop(2, "TWO", prompted=False, background=1)
        await rig.claude_stop(4, "FOUR", prompted=True, background=1)
        assert _outputs(rig) == ["THREE"]


async def test_later_results_still_arrive_after_a_restart() -> None:
    """Recovery finds the result in the history, without the turn it came from."""
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.restart()
        # The forwarder did not get an answer to its report and repeats it.
        await rig.claude_stop(1, "ONE", prompted=True)
        assert await rig.read_inbox() == 1

        await rig.claude_stop(2, "TWO", prompted=False)
        assert _outputs(rig) == ["TWO"]


async def test_restart_after_everything_was_read_keeps_whose_turns_are_whose() -> None:
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        await rig.restart()
        assert rig.inbox.empty()

        await rig.claude_stop(2, "TWO", prompted=False)
        assert await rig.read_inbox() == 1
        await rig.restart()
        await rig.claude_stop(3, "A person's answer", prompted=True)
        assert rig.inbox.empty()


async def test_result_whose_receipt_write_fails_is_acknowledged_and_the_write_repeated() -> None:
    async with _rig() as rig:
        entry = rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()

        rig.server.receipts_fail = True
        await rig.claude_stop(2, "TWO", prompted=False, background=1)
        await rig.sweep()
        assert rig.server.labels["omnigent.subagent.delivered_id"] == entry.work_id

        rig.server.receipts_fail = False
        await rig.sweep()
        await poll_until_async(lambda: rig.server.receipts[-1] == "", interval_s=0.01)
        await rig.restart()
        assert _outputs(rig) == ["TWO"]


async def test_slow_receipt_write_does_not_undo_a_newer_read() -> None:
    """Only the older write is slow; without one writer at a time the newer one overtakes it."""
    async with _rig() as rig:
        first = rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()

        slow = asyncio.Event()
        rig.server.receipt_gates = [slow]
        await rig.claude_stop(2, "TWO", prompted=False)
        await poll_until_async(lambda: rig.server.waiting_receipts, interval_s=0.01)
        second = rig.dispatch()
        await rig.claude_stop(3, "THREE", prompted=True)
        read = asyncio.create_task(rig.read_inbox())
        await poll_until_async(
            lambda: subagent_work.get_subagent_work(_CHILD) is None, interval_s=0.01
        )
        slow.set()
        await read
        await poll_until_async(lambda: not rig.server.waiting_receipts, interval_s=0.01)

        assert rig.server.receipts == [first.work_id, "", second.work_id]


async def test_result_waits_for_a_retry_while_the_session_cannot_be_read() -> None:
    """After a restart only the server knows whose turn ended."""
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        await rig.restart()

        rig.server.failing_reads = 2
        await rig.claude_stop(2, "TWO", prompted=False, refused=True)
        await rig.claude_stop(2, "TWO", prompted=False)
        assert _outputs(rig) == ["TWO"]


async def test_session_read_once_is_enough_to_know_whose_turn_ended() -> None:
    async with _rig() as rig:
        entry = rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        await rig.restart()

        rig.server.reads_before_failing = 1
        rig.server.failing_reads = 1
        await rig.claude_stop(2, "TWO", prompted=False)
        assert [item["work_id"] for item in _drain(rig)] == [entry.work_id]


@pytest.mark.parametrize("read", [False, True], ids=["unread", "read"])
@pytest.mark.parametrize("prompt", [None, "Tell me a secret."], ids=["survivor", "a-persons"])
async def test_only_the_cancelled_turn_itself_corrects_a_cancel(
    prompt: str | None, read: bool
) -> None:
    async with _rig("codex-native") as rig:
        rig.dispatch()
        await rig.run_turn("ONE", ends=False)
        rig.state.mark_subagent_terminal_and_wake(_CHILD, status="cancelled", output="")
        if read:
            await rig.read_inbox()

        if prompt is None:
            await rig.end_turn(turn_completed=True, response_id=rig.codex_turn, output="ONE")
        else:
            await rig.run_turn(prompt, turn_completed=True)
            await rig.run_turn(_OWN_WAKE, turn_completed=True)

        expected = [] if read else ["cancelled"]
        assert [item["status"] for item in _drain(rig)] == expected + ["completed"] * (not prompt)


async def test_answer_after_two_self_resumed_turns_still_arrives() -> None:
    """The parent read each of them; the dispatch's own prompt was still waiting."""
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        rig.dispatch()
        for turn in (2, 3):
            await rig.claude_stop(turn, "STILL ON ONE", prompted=False)
            await rig.read_inbox()

        await rig.claude_stop(4, "TWO", prompted=True)
        assert _outputs(rig) == ["TWO"]


async def test_dispatch_that_only_steered_a_turn_is_answered_by_it() -> None:
    """What a person asks afterwards is theirs."""
    async with _rig() as rig:
        rig.dispatch()
        await rig.claude_stop(1, "ONE", prompted=True)
        await rig.read_inbox()
        rig.dispatch()
        await rig.claude_stop(2, "TWO", prompted=False, turn_took_input=True)
        assert _outputs(rig) == ["TWO"]

        await rig.claude_stop(3, "A person's answer", prompted=True)
        assert rig.inbox.empty()


async def test_pasted_notice_with_a_question_is_a_persons_turn() -> None:
    async with _rig("openai-agents") as rig:
        rig.dispatch()
        await rig.run_turn("Run the tests with a sub-agent.")
        await rig.read_inbox()

        await rig.run_turn(f"{_OWN_WAKE} Why did I get this?")
        assert rig.inbox.empty()


async def test_cancelling_a_child_with_a_held_result_stops_it_and_sends_the_result() -> None:
    async with _rig() as rig:
        await _hold_a_second_result(rig)

        answer = await _cancel_subagent_task(
            {"task_id": _CHILD},
            conversation_id=_PARENT,
            server_client=rig.server,  # type: ignore[arg-type]
        )

        assert json.loads(answer)["cancel_requested"] is True
        assert rig.server.stops == ["interrupt"]
        assert _outputs(rig) == ["TWO"]


async def test_childs_question_brings_its_held_result_along() -> None:
    async with _rig("claude-sdk") as rig:
        created = await rig.client.post(
            "/v1/sessions", json={"session_id": _PARENT, "agent_id": "ag_worker"}
        )
        assert created.status_code == 201, created.text
        await _hold_a_second_result(rig)

        asked = await rig.client.post(
            f"/v1/sessions/{_PARENT}/events",
            json={
                "type": "child_question",
                "child_questions_to_parent": True,
                "generation": "0" * 32,
                "conversation_id": _CHILD,
                "elicitation_id": "question",
                "parent_deadline": time.time() + 60,
                "questions": [{"question": "Color?", "options": [{"label": "Blue"}]}],
            },
        )

        assert asked.status_code == 200, asked.text
        assert [item["type"] for item in _drain(rig)] == ["child_question", "sub_agent"]


async def test_launch_that_was_put_off_and_then_finished_is_not_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The parent may leave the result unread past the end of the extension."""
    clock = [time.time()]
    monkeypatch.setattr(subagent_work.time, "time", lambda: clock[0])
    async with _rig() as rig:
        rig.server.child_status = "in_progress"
        clock[0] = (
            rig.dispatch().created_at + subagent_work.resolve_subagent_launch_timeout_s() + 1
        )
        await rig.sweep()

        rig.server.child_status = "completed"
        await rig.claude_stop(1, "ONE", prompted=True)
        clock[0] += subagent_work.resolve_subagent_launch_timeout_s() + 1
        await rig.sweep()
        assert _outputs(rig) == ["ONE"]


@pytest.mark.parametrize("accepted", [False, True], ids=["unacknowledged", "accepted-by-codex"])
async def test_sweep_puts_a_launch_failure_off_only_while_the_server_sees_work(
    monkeypatch: pytest.MonkeyPatch, accepted: bool
) -> None:
    """A Codex turn that was accepted but never began looks busy to the server too."""
    clock = [time.time()]
    monkeypatch.setattr(subagent_work.time, "time", lambda: clock[0])
    async with _rig("codex-native") as rig:
        rig.server.child_status = "in_progress"
        entry = rig.dispatch()
        clock[0] = entry.created_at
        if accepted:
            await rig.run_turn("ONE", ends=False)
        clock[0] += subagent_work.resolve_subagent_launch_timeout_s() + 1
        await rig.sweep()
        if not accepted:
            assert (entry.status, rig.inbox.empty()) == ("waiting", True)
            # Its runner died, so the server no longer sees a turn.
            rig.server.child_status = "failed"
            clock[0] += subagent_work.resolve_subagent_launch_timeout_s() + 1
            await rig.sweep()

        assert [item["status"] for item in _drain(rig)] == ["failed"]

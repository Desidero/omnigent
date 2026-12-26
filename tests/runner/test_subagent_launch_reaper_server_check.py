"""The launch reaper consults the server before failing an expired dispatch.

A lost start acknowledgment does not prove a child never started, so an expired
dispatch whose result the server still holds is handed to recovery rather than
reported to the parent as failed.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Iterator

import httpx
import pytest

from omnigent.runner import subagent_work

_PARENT = "conv_parent_reaper"
_CHILD = "conv_child_reaper"


@pytest.fixture
def tracked_dispatch() -> Iterator[subagent_work._SubagentWorkEntry]:
    """One registered dispatch, with the module's global registries scrubbed."""
    subagent_work._subagent_work_by_child.clear()
    subagent_work._subagent_work_by_parent.clear()
    entry = subagent_work.register_subagent_work(
        parent_session_id=_PARENT,
        child_session_id=_CHILD,
        agent="worker",
        title="work",
    )
    try:
        yield entry
    finally:
        subagent_work._subagent_work_by_child.clear()
        subagent_work._subagent_work_by_parent.clear()


def _reap(
    dispatch_at_work: str | None,
    *,
    delivered: list[tuple[str, str]],
    after_s: float = 200.0,
) -> list[subagent_work._SubagentWorkEntry]:
    """Sweep once with the server seeing the child at work on *dispatch_at_work*, if any."""
    return subagent_work.reap_stalled_subagent_launches(
        now=time.time() + after_s,
        timeout_s=180.0,
        mark_terminal=lambda child_id, *, status, output: delivered.append((child_id, status)),
        working={_CHILD: dispatch_at_work} if dispatch_at_work else {},
    )


def test_live_child_is_left_to_recovery_instead_of_failed(tracked_dispatch) -> None:
    """Failing it would wake the parent with a false error; a late start still promotes it."""
    delivered: list[tuple[str, str]] = []

    assert _reap(tracked_dispatch.work_id, delivered=delivered) == []

    assert delivered == []
    assert tracked_dispatch.status == "waiting"
    assert tracked_dispatch.launch_timed_out is False
    subagent_work.mark_subagent_work_started(_CHILD)
    assert tracked_dispatch.status == "running"


def test_live_child_puts_the_verdict_off_only_so_long(tracked_dispatch) -> None:
    """The server may go on calling it busy after the child's runner is gone."""
    delivered: list[tuple[str, str]] = []

    for after_s in range(200, 3600, 200):
        assert _reap(tracked_dispatch.work_id, delivered=delivered, after_s=after_s) == []
    assert _reap(tracked_dispatch.work_id, delivered=delivered, after_s=3601) == [tracked_dispatch]
    assert delivered == [(_CHILD, "failed")]


def test_dispatch_put_off_fails_once_the_child_is_no_longer_busy(tracked_dispatch) -> None:
    delivered: list[tuple[str, str]] = []

    assert _reap(tracked_dispatch.work_id, delivered=delivered) == []
    assert _reap(None, delivered=delivered, after_s=300) == []
    assert _reap(None, delivered=delivered, after_s=400) == [tracked_dispatch]


def test_accepted_turn_that_never_starts_fails_although_the_server_says_busy(
    tracked_dispatch,
) -> None:
    """The server only repeats what this runner told it when it handed the prompt over."""
    delivered: list[tuple[str, str]] = []
    subagent_work.mark_subagent_work_started(_CHILD)
    tracked_dispatch.awaiting_child_start_since = time.time()

    assert _reap(tracked_dispatch.work_id, delivered=delivered) == [tracked_dispatch]
    assert delivered == [(_CHILD, "failed")]


@pytest.mark.parametrize("dispatch_at_work", [None, "subagent_other"])
def test_expired_dispatch_fails_when_the_server_does_not_see_it_at_work(
    tracked_dispatch, dispatch_at_work: str | None
) -> None:
    delivered: list[tuple[str, str]] = []

    assert _reap(dispatch_at_work, delivered=delivered) == [tracked_dispatch]
    assert delivered == [(_CHILD, "failed")]
    assert tracked_dispatch.launch_timed_out is True


async def test_server_is_asked_only_about_parents_of_expired_launches(tracked_dispatch) -> None:
    reads: list[str] = []

    async def reader(parent_id: str) -> dict[str, str | None]:
        reads.append(parent_id)
        raise httpx.ConnectError("The server is restarting")

    async def ask(after_s: float) -> dict[str, str | None]:
        now = tracked_dispatch.created_at + after_s
        return await subagent_work._working_dispatches(reader, now=now, timeout_s=180.0)

    assert (await ask(1), reads) == ({}, [])
    # An unreadable server leaves the local verdict.
    assert (await ask(200), reads) == ({}, [_PARENT])


async def test_dispatch_expiring_during_the_server_reads_is_not_failed_unchecked(
    tracked_dispatch, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its server state was never read, so this pass must leave it to the next one."""
    timeout_s = subagent_work.resolve_subagent_launch_timeout_s()
    other = subagent_work.register_subagent_work(
        parent_session_id="conv_other_parent",
        child_session_id="conv_other_child",
        agent="worker",
        title="younger",
    )
    clock = [tracked_dispatch.created_at + timeout_s + 1]
    other.created_at = clock[0] - timeout_s + 1
    monkeypatch.setattr(subagent_work.time, "time", lambda: clock[0])
    swept = asyncio.Event()

    async def _slow_reader(_parent_id: str) -> dict[str, str | None]:
        clock[0] += 60
        return {}

    async def _end_of_pass() -> None:
        swept.set()
        await asyncio.Event().wait()

    failed: list[str] = []
    reaper = asyncio.create_task(
        subagent_work.run_subagent_launch_reaper(
            interval_s=0,
            mark_terminal=lambda child_id, *, status, output: failed.append(child_id),
            reconcile_pending=_end_of_pass,
            working_dispatches=_slow_reader,
        )
    )
    try:
        await asyncio.wait_for(swept.wait(), timeout=5)
    finally:
        reaper.cancel()

    assert failed == [_CHILD]
    assert other.status == "launching"

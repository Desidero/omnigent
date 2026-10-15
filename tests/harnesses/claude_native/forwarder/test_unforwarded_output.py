"""What the forwarder still owes the server, which decides when its runner may stop."""

from __future__ import annotations

import asyncio
import json
import os
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio

from omnigent.harnesses.claude_native import bridge, forwarder
from omnigent.harnesses.claude_native.forwarder import unforwarded_output
from tests._helpers.polling import poll_until_async
from tests.harnesses.claude_native.forwarder._support import _start_recording_server

pytestmark = pytest.mark.asyncio


class _Session:
    """A Claude session with its forwarder running against a server that can refuse items."""

    def __init__(self, root: Path) -> None:
        self.bridge_dir = root / "bridge"
        self.transcript = root / "session.jsonl"
        self.refuse_items = False
        self.hook("SessionStart", source="startup")

    def status_for(self, body: dict[str, Any]) -> int:
        return 503 if self.refuse_items and body["type"] == "external_conversation_item" else 202

    def hook(self, name: str, **fields: Any) -> None:
        bridge.record_hook_event(
            self.bridge_dir,
            {
                "hook_event_name": name,
                "session_id": "claude-main",
                "transcript_path": str(self.transcript),
                **fields,
            },
        )

    def write(self, role: str, text: str, path: Path | None = None) -> None:
        content = [{"type": "text", "text": text}]
        record = {
            "type": role,
            "uuid": f"{role}-{text}",
            "message": {"role": role, "content": content},
        }
        with (path or self.transcript).open("a") as stream:
            stream.write(json.dumps(record) + "\n")

    def age(self, seconds: float) -> None:
        """Make Claude's files look untouched for *seconds*."""
        written_at = time.time() - seconds
        for path in (self.transcript, self.bridge_dir / "hooks.jsonl"):
            if path.exists():
                os.utime(path, (written_at, written_at))

    async def owes(self, expected: str | None, *, quiet_s: float = 2.0) -> None:
        def matches() -> bool:
            self.age(quiet_s)
            return unforwarded_output(self.bridge_dir) == expected

        await poll_until_async(matches, timeout_s=10.0, interval_s=0.02)


@pytest_asyncio.fixture
async def session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[_Session]:
    monkeypatch.setattr(bridge, "_TRUSTED_PARENT", tmp_path)
    monkeypatch.setattr(bridge, "_BRIDGE_ROOT", tmp_path)
    running = _Session(tmp_path)
    server, thread, base_url = _start_recording_server(running.status_for)
    task = asyncio.create_task(
        forwarder.supervise_forwarder(
            base_url=base_url,
            headers={},
            session_id="conv_main",
            bridge_dir=running.bridge_dir,
            agent_name="claude-native-ui",
            start_at_end=False,
            poll_interval_s=0.02,
        )
    )
    yield running
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await asyncio.to_thread(server.shutdown)
    server.server_close()
    thread.join()


async def test_an_open_turn_is_outstanding_until_it_ends(session: _Session) -> None:
    """Everything written so far is sent, but the pane can go idle before the reply."""
    session.hook("UserPromptSubmit")
    session.write("user", "Write the story.")
    await session.owes("turn end")

    session.write("assistant", "The end.")
    session.hook("Stop")
    session.age(0)
    assert unforwarded_output(session.bridge_dir) == "recent writes"
    await session.owes(None)


async def test_a_reply_the_server_refused_is_outstanding_after_stop(session: _Session) -> None:
    """The Stop hook is reported even when the reply before it could not be."""
    session.hook("UserPromptSubmit")
    session.write("user", "Write the story.")
    await session.owes("turn end")

    session.refuse_items = True
    session.write("assistant", "The end.")
    session.hook("Stop")
    await session.owes("transcript")

    session.refuse_items = False
    await session.owes(None)


async def test_a_turn_no_hook_ended_is_over_once_claude_is_quiet(session: _Session) -> None:
    """Interrupting Claude runs no hook."""
    session.hook("UserPromptSubmit")
    session.write("user", "Write the story.")
    session.write("assistant", "Once upon")
    await session.owes("turn end")
    await session.owes(None, quiet_s=5.0)


@pytest.mark.parametrize(
    ("event", "fields", "is_open"),
    [
        ("Stop", {}, False),
        ("StopFailure", {}, False),
        ("SessionStart", {"source": "clear"}, False),
        ("SessionStart", {"source": "compact"}, True),
        ("PreToolUse", {}, True),
    ],
)
async def test_which_hooks_end_a_turn(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    event: str,
    fields: dict[str, str],
    is_open: bool,
) -> None:
    monkeypatch.setattr(bridge, "_TRUSTED_PARENT", tmp_path)
    monkeypatch.setattr(bridge, "_BRIDGE_ROOT", tmp_path)
    session = _Session(tmp_path)
    assert not bridge.turn_open_by_hooks(session.bridge_dir)
    session.hook("UserPromptSubmit")
    session.hook(event, **fields)
    assert bridge.turn_open_by_hooks(session.bridge_dir) is is_open


@pytest.mark.parametrize(
    ("child_session", "sent", "age_s", "expected"),
    [
        ("conv_child", False, 60.0, "sub-agent transcript"),
        ("conv_child", True, 0.0, None),
        ("", False, 0.0, None),
        (None, False, 0.0, "new sub-agent"),
        (None, False, 60.0, None),
    ],
    ids=["behind", "sent", "given-up", "just-started", "never-registered"],
)
async def test_which_sub_agent_transcripts_are_outstanding(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    child_session: str | None,
    sent: bool,
    age_s: float,
    expected: str | None,
) -> None:
    """Claude writes each Task sub-agent's work to its own file beside the transcript."""
    monkeypatch.setattr(bridge, "_TRUSTED_PARENT", tmp_path)
    monkeypatch.setattr(bridge, "_BRIDGE_ROOT", tmp_path)
    session = _Session(tmp_path)
    session.age(10.0)
    hooks_end = (session.bridge_dir / "hooks.jsonl").stat().st_size
    forwarder._write_hook_state(
        session.bridge_dir, forwarder.HookForwardState(event_cursor=1, byte_offset=hooks_end)
    )
    subagents = session.transcript.with_suffix("") / "subagents"
    subagents.mkdir(parents=True)
    child, meta = subagents / "agent-a1.jsonl", subagents / "agent-a1.meta.json"
    session.write("assistant", "Auth is fine.", child)
    meta.write_text(json.dumps({"agentType": "researcher", "description": "auth"}))
    for path in (child, meta):
        os.utime(path, (time.time() - age_s,) * 2)
    entries = {}
    if child_session is not None:
        entries["a1"] = forwarder.SubagentEntry(
            subagent_id="a1",
            child_conversation_id=child_session,
            byte_offset=child.stat().st_size if sent else 0,
        )
    forwarder._write_subagent_forward_state(
        session.bridge_dir, forwarder.SubagentForwardState(subagents=entries)
    )

    assert unforwarded_output(session.bridge_dir) == expected

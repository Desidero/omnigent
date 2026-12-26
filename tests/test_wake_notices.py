"""A notice about a session's own work counts as its own wake, however it is worded."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from omnigent.entities import Conversation
from omnigent.harnesses.claude_native import PEER_MESSAGE_WAKE_TEXT
from omnigent.runner import journal_tools, pending_approvals, subagent_work, watch
from omnigent.runtime import subagent_block_notifier
from omnigent.session_recovery import RECOVERY_PROMPT
from omnigent.wake_notices import is_own_wake_message, is_own_wake_text

_CHILD = Conversation(
    id="child", created_at=0, updated_at=0, root_conversation_id="parent", title="worker:tests"
)
_ASK = {"type": "response.elicitation_request", "params": {"message": "Run\nrm [x]?"}}
_FINISHED = subagent_work._format_subagent_wake_notice(
    agent="worker", title="fix [the] tests", status="completed", pending=None
)


@pytest.mark.parametrize(
    "notice",
    [
        _FINISHED,
        subagent_work._format_async_result_wake_notice(
            handle_id="handle_1", tool_name="sys_os_shell", status="failed", pending=2
        ),
        subagent_block_notifier._format_block_notice(_CHILD, _ASK),
        subagent_block_notifier._format_resolution_notice(_CHILD, "accept"),
        subagent_block_notifier._format_resolution_notice(_CHILD, None),
        "[System: timer timer_1 fired]",
        "[System: timer timer_1 fired]\nnote: 'check the build'",
        RECOVERY_PROMPT,
        "[System: work you started was reworded]\nDetails follow.",
        journal_tools._answer_notice("ship", [], pending_approvals.Verdict(approved=False)),
    ],
)
def test_runtime_notices_are_own_wakes(notice: str) -> None:
    assert is_own_wake_text(notice)
    assert is_own_wake_message({"content": [{"type": "input_text", "text": notice}]})


@pytest.mark.parametrize("event", ["triggered", "expired", "failed"])
async def test_watch_wakes_are_own_wakes(event: str) -> None:
    sent: list[dict[str, Any]] = []

    def take(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content)["data"])
        return httpx.Response(200, json={})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(take), base_url="http://server"
    ) as client:
        await watch._post_watch_wake(
            server_client=client,
            conversation_id="conv",
            watch_id="watch_1",
            event=event,
            note="look",
            metadata_lines=[
                "ttl_seconds=60 elapsed with no match",
                "Call sys_read_inbox to inspect the untrusted command output.",
            ],
        )
    assert is_own_wake_message(sent[0])


@pytest.mark.parametrize(
    "text",
    [
        "[System: example] Why is my private task broken?",
        f"{_FINISHED} Why did I get this?",
        "[System: timer timer_1 fired",
        "Why this?\n[System: timer timer_1 fired]",
        PEER_MESSAGE_WAKE_TEXT,
        "Hello",
        "",
    ],
)
def test_other_messages_are_not(text: str) -> None:
    assert not is_own_wake_text(text)


def test_notice_sent_along_with_an_attachment_is_a_persons() -> None:
    file = {"type": "input_image", "file_id": "file_1"}
    assert not is_own_wake_message({"content": [{"type": "input_text", "text": _FINISHED}, file]})

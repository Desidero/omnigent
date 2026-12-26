"""Recognize the notices the runtime sends a session about its own work."""

from __future__ import annotations

import re
from collections.abc import Mapping

from omnigent.harnesses.claude_native import PEER_MESSAGE_WAKE_TEXT

# A bracket alone on the first line; what a person adds to a pasted notice follows it there.
_NOTICE = re.compile(r"\[System: [^\n]*\](?:\n.*)?", re.DOTALL)


def is_own_wake_text(text: str) -> bool:
    """
    Whether a prompt is a runtime notice about work the session started itself.

    A finished sub-agent, background task, timer or watch wakes a session this way.
    A turn it starts carries on what the session was already doing, unlike a turn
    started by a person or by another session's message.

    :param text: The prompt text, e.g. ``"[System: timer timer_1 fired]"``.
    :returns: ``True`` for such a notice.
    """
    text = text.strip()
    return _NOTICE.fullmatch(text) is not None and text != PEER_MESSAGE_WAKE_TEXT


def is_own_wake_message(body: Mapping[str, object]) -> bool:
    """
    Whether a message sent to a session is only a runtime notice, as above.

    :param body: The message, e.g.
        ``{"content": [{"type": "input_text", "text": "[System: ..."}]}``.
    :returns: ``True`` when such a notice is all it says.
    """
    content = body.get("content")
    if not isinstance(content, list) or len(content) != 1:
        return False
    text = content[0].get("text") if isinstance(content[0], dict) else None
    return isinstance(text, str) and is_own_wake_text(text)

"""Claude Code's auto-compact window for a session.

An automation can cap the context at which Claude Code compacts automatically
(Claude Code's ``autoCompactWindow`` setting). The server stores the cap as the
:data:`~omnigent.stores.conversation_store.CLAUDE_COMPACT_WINDOW_LABEL_KEY`
session label. claude-native reads that label when it launches Claude Code;
claude-sdk receives it on each turn as a ``compaction`` entry of the request's
``context_management``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from omnigent.entities.scheduled_task import MAX_COMPACT_WINDOW_TOKENS, MIN_COMPACT_WINDOW_TOKENS

# The ``context_management`` entry type that carries the window.
COMPACTION_ENTRY_TYPE = "compaction"
# The ``ExecutorConfig.extra`` key a turn's window reaches an executor under. A
# turn without it keeps the window the executor already has.
AUTO_COMPACT_WINDOW_EXTRA = "auto_compact_window"


def valid_compact_window(value: object) -> int | None:
    """*value* as a window Claude Code accepts, or ``None``.

    :param value: An int, or its decimal string, e.g. ``"200000"``.
    :returns: The window in tokens, or ``None`` when *value* is missing, not a
        whole number, or outside the supported range.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        value = value.strip()
        # ASCII digits only: ``isdigit`` also accepts characters ``int`` rejects, like "²".
        if not 0 < len(value) <= 8 or not value.isascii() or not value.isdigit():
            return None
        value = int(value)
    if not isinstance(value, int):
        return None
    if not MIN_COMPACT_WINDOW_TOKENS <= value <= MAX_COMPACT_WINDOW_TOKENS:
        return None
    return value


def compact_window_from_labels(labels: Mapping[str, Any] | None) -> int | None:
    """The window a session's labels set, or ``None`` for Claude Code's own."""
    from omnigent.stores.conversation_store import CLAUDE_COMPACT_WINDOW_LABEL_KEY

    if not labels:
        return None
    return valid_compact_window(labels.get(CLAUDE_COMPACT_WINDOW_LABEL_KEY))


def compaction_context_management(window: int | None) -> list[dict[str, Any]]:
    """The ``context_management`` a turn carries for *window*.

    An empty list says the session has no window, so a harness drops one it had.
    """
    if window is None:
        return []
    return [{"type": COMPACTION_ENTRY_TYPE, "compact_threshold": window}]


def compact_window_from_context_management(entries: object) -> int | None:
    """The window a turn's ``context_management`` carries, or ``None`` for none."""
    if not isinstance(entries, list):
        return None
    for entry in entries:
        if isinstance(entry, Mapping) and entry.get("type") == COMPACTION_ENTRY_TYPE:
            return valid_compact_window(entry.get("compact_threshold"))
    return None

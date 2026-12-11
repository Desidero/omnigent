"""Tests for reading and carrying a session's Claude Code compaction window."""

from __future__ import annotations

import pytest

from omnigent.claude_compact_window import (
    compact_window_from_context_management,
    compact_window_from_labels,
    compaction_context_management,
    valid_compact_window,
)
from omnigent.stores.conversation_store import CLAUDE_COMPACT_WINDOW_LABEL_KEY


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (200_000, 200_000),
        ("200000", 200_000),
        (" 100000 ", 100_000),
        (10_000_000, 10_000_000),
        (99_999, None),
        (10_000_001, None),
        ("2e5", None),
        ("\u00b2", None),
        ("\u0662\u0660\u0660\u0660\u0660\u0660", None),
        ("2" * 5000, None),
        ("", None),
        ("-200000", None),
        (200_000.0, None),
        (True, None),
        (None, None),
    ],
)
def test_valid_compact_window(value: object, expected: int | None) -> None:
    assert valid_compact_window(value) == expected


def test_labels_and_context_management_round_trip() -> None:
    labels = {CLAUDE_COMPACT_WINDOW_LABEL_KEY: "250000"}
    window = compact_window_from_labels(labels)
    assert window == 250_000
    assert compact_window_from_context_management(compaction_context_management(window)) == window
    assert compact_window_from_labels({}) is None
    assert compact_window_from_labels(None) is None
    assert compaction_context_management(None) == []
    assert compact_window_from_context_management([]) is None
    assert compact_window_from_context_management(None) is None
    # Other strategies are not a compaction window.
    assert compact_window_from_context_management([{"type": "other", "limit": 300_000}]) is None

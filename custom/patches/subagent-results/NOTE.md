# subagent-results

Needs: none
Covers: d80afa84a790b0fe

A parent agent hears of every result its sub-agent produces for it. A
sub-agent often ends its turn to wait for something it started (a background
command, a timer, its own sub-agent), reports that, and carries on by itself
when it finishes. The parent used to get only the first report and could wait
for hours for the real one; each later result now reaches it too, under the
same request. A turn that a person or another session prompted is not sent to
the parent. The first result is sent at once; a later one that leaves a
background command running is held for at most five minutes, and only the
newest is sent. A sub-agent the server still sees working is no longer
reported as failed because its start signal was lost.

- **Turn on:** always on, no flag or setting.
- **Known limits:** covers sub-agents only. A session started on its own and
  watched by another is not covered yet, nor is a parent whose session has
  stopped. Only Claude reports commands that still run, so a Codex sub-agent
  wakes its parent at once even with one running. Codex and SDK sub-agents are
  covered when they run in the parent's own runner. After a runner restart a
  result can arrive twice.
- **Docs:** the sub-agent rules in
  [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** patch 01 is carried from
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) and patch 03,
  with fixes, from [#18636](https://github.com/omnigent-ai/omnigent/pull/18636)
  (neither ours, both open); drop each once it merges. Patch 02 is not
  proposed yet.

## Must hold

- A turn a sub-agent starts because its own sub-agent, timer or background command finished reports to the parent under the dispatch it belongs to. A turn someone else prompted, one typed into Codex's own terminal, and a replay never do, nor do they replace an unread result.
- A dispatch is answered by the turn that took its prompt, not by the first turn that ends.
- The first result of a dispatch is never held. A held one is sent when a turn ends with nothing running or fails, when someone else prompts the sub-agent, on a question or a stop, or five minutes after the first was held.
- The parent's read receipt is withdrawn while a newer result is unread, so a restarted runner recovers it.
- After a cancel only the cancelled turn itself can still correct the outcome.
- A launch past its limit fails only when the server doesn't see the sub-agent working, and at most an hour later; an accepted Codex turn that never started gets no extension.
- Patch 01 stays the upstream pull request's change, under its author's name.

## Key code

- `omnigent/runner/subagent_turns.py`: `ChildTurns`, `TurnVerdict`
- `omnigent/runner/subagent_work.py`: `mark_subagent_work_terminal`, `release_held_result`, `reap_stalled_subagent_launches`, `run_subagent_launch_reaper`
- `omnigent/wake_notices.py`: `is_own_wake_text`, `is_own_wake_message`
- `omnigent/runner/subagent_recovery.py`: `restore_read_dispatch`

## Tests

- `tests/runner/test_subagent_later_results.py`
- `tests/runner/test_subagent_turns.py`
- `tests/runner/test_subagent_launch_reaper_server_check.py`
- `tests/runner/test_native_subagent_inbox_delivery.py::test_later_child_turn_delivery`
- `tests/test_wake_notices.py`

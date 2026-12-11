Title: Let an automation cap the Claude Code auto-compact window of its sessions

## Problem

An automation that keeps one session going, such as a trigger's polling session or a `session_mode: "continue"` automation, carries a growing context into every turn. Claude Code only auto-compacts as the context nears the model's full window, so on a model with a large window each turn of a long-lived automation session re-sends a very large context, which costs more per turn than the work needs. The agent can ask for compaction itself (PR #15884), but there is no way to say up front, per automation, "keep these sessions smaller".

Claude Code already has the knob: the `autoCompactWindow` setting (also `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and `--autocompact`), which makes it compact as the context nears that size, or the model's window if that is smaller.

## Proposal

An optional per-automation field, `compact_window_tokens` (a whole number from 100,000, Claude Code's minimum, up to a sanity cap; unset keeps Claude's default):

- Accepted by `POST`/`PATCH /v1/scheduled-tasks` (`null` clears it), by `sys_scheduled_task_create`/`update`, and by the dialog's Advanced settings, with a short help line on the cost and compaction trade-off.
- Applied to every Claude Code session the automation runs: each run's session, the continued session, and sessions a run starts with `sys_session_create`, on both `claude-native` (written into `autoCompactWindow` in the settings Claude Code launches with) and `claude-sdk` (passed per turn; a changed window relaunches the client with its history, as a changed effort already does).
- A continued session takes a change at its next run; a `claude-native` terminal that is already running keeps its window until it restarts.
- Other harnesses ignore it. Codex has a similar setting (`model_auto_compact_token_limit`) that could follow later.

It needs one additive nullable column on `scheduled_tasks`.

I have an implementation ready and can open a PR if this direction works for you.

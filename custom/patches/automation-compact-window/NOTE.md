# automation-compact-window

Needs: side-schemas
Covers: 00c8fc8d2bd6fcd3

An automation can cap the context at which Claude Code auto-compacts in the
sessions it runs: `compact_window_tokens` (100,000 to 10,000,000; blank keeps
Claude's default), set in the REST API, the `sys_scheduled_task_create` and
`sys_scheduled_task_update` tools, or **Compact context at (tokens)** under the
dialog's Advanced settings. Each run's session, the continued session (such as a
trigger's polling session) and the sessions a run starts get it, on
`claude-native` (Claude Code's `autoCompactWindow` setting at launch) and
`claude-sdk` (per turn; a change relaunches the client with its history). Other
harnesses ignore it. In this build the window is kept in the `task_compact` side
store, not in a main-chain column.

- **Turn on:** on by default; nothing changes until an automation sets a window.
- **Docs:** [Automations: Creating an automation](../AUTOMATIONS.md#creating-an-automation) (Compacting Claude sessions sooner).
- **Upstream:** proposed from `feat/automation-compact-window` (issue and pull request not opened yet); patch 02 is fork-only storage and goes when the column lands upstream.

## Must hold

- A task with a window gives every new run session, and every session a run starts, the label `omnigent.claude.compact_window_tokens`; a task without one gives none.
- An automation run brings a continued session's label up to date (set, change or clear) before sending its prompt; reminders and timers leave it alone.
- claude-native launches Claude Code with `autoCompactWindow` in its `--settings` when the session has the label.
- On a Factory role session that also has the label, the automation's window replaces the role's in Claude Code's environment (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`), so both carry one value.
- claude-sdk sets `autoCompactWindow` in the client's settings, relaunches with history when the window changes or clears, and keeps the client when a turn carries no window.
- PATCH with `compact_window_tokens: null` clears it; values outside 100,000 to 10,000,000, strings, floats and booleans are refused with 422.
- The main `scheduled_tasks` table and Alembic chain don't change; the window commits in the same transaction as the task write that sets it. An agent's change of a window still asks for approval, since upstream's list of routine updates doesn't name it; a Factory Lead or role managing its own automations isn't asked.
- If the side store can't be set up, tasks read as having no window, other updates still work, and setting or clearing a window fails with `storage_unavailable`.
- Reading a task's window looks up that task's id, and a list reads its page's windows in a few batched reads, never every window in the workspace; a list and a get of the same task agree.
- Deleting a task deletes its window; a task created under a reused id starts without one.
- A label that isn't a short ASCII number in range reads as no window and never fails event delivery; the Databricks and open-responses executors never pass the window to the model API.

## Key code

- `omnigent/claude_compact_window.py`: `valid_compact_window`, `compact_window_from_labels`, `compaction_context_management`
- `omnigent/stores/scheduled_task_store/compact_windows.py`: `compact_window_of`, `save_compact_window`, `prepare_compact_windows`
- `omnigent/stores/scheduled_task_store/sqlalchemy_store.py`: `_to_entity`
- `omnigent/server/routes/scheduled_tasks.py`: `CreateScheduledTaskRequest`, `UpdateScheduledTaskRequest`
- `omnigent/server/scheduled/fire.py`: `_session_labels`, `_sync_compact_window`
- `omnigent/server/routes/_sessions/orchestration.py`: `_forward_event_to_runner`
- `omnigent/inner/claude_sdk_executor.py`: `_with_auto_compact_window`
- `omnigent/harnesses/claude_native/bridge.py`: `build_hook_settings`
- `web/src/components/scheduled/AutomationCompactWindowField.tsx`: `parseCompactWindow`

## Tests

- `tests/server/integration/test_scheduled_tasks_routes.py::test_compact_window_is_saved_changed_and_cleared`
- `tests/stores/test_scheduled_task_store.py::test_compact_windows_live_in_their_side_store`
- `tests/stores/test_scheduled_task_store.py::test_compact_windows_are_read_by_task_id`
- `tests/stores/test_scheduled_task_store.py::test_compact_windows_page_across_read_batches_and_list_pages`
- `tests/stores/test_scheduled_task_store.py::test_a_deleted_task_takes_its_compact_window_with_it`
- `tests/stores/test_scheduled_task_store.py::test_an_unavailable_side_store_reads_no_window_and_refuses_one`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_compact_window_changes_are_refused_while_its_store_is_unavailable`
- `tests/server/scheduled/test_fire.py::test_continue_gives_the_session_the_current_compaction_window`
- `tests/inner/test_claude_sdk_executor.py::test_compact_window_changes_rebuild_client_with_the_setting`
- `tests/runner/test_app_claude_native_launch_args.py::test_claude_launch_metadata_reads_the_compaction_window`
- `tests/runner/test_app_sessions_native_terminals_autocreate.py::test_an_automation_window_wins_over_the_role_window`
- `web/src/components/scheduled/AutomationCompactWindowField.test.tsx`

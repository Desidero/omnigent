<!-- Draft PR body for the automation-compact-window series; title: feat(automations): set a Claude Code compaction window per automation -->
> Status: not filed. Branch `feat/automation-compact-window` is pushed; the issue draft comes first.

## Related issue

Closes #<issue>

## Summary

A long-lived automation session (a trigger's polling session, or a `continue` automation) re-sends an ever larger context every turn, because Claude Code only auto-compacts near the model's full window. This lets an automation cap that window.

- New optional field `compact_window_tokens` on scheduled tasks (100,000 to 10,000,000; unset keeps Claude's default), in the REST API (`null` on PATCH clears it), the `sys_scheduled_task_create`/`update` tools and the approval summary, and the dialog's Advanced settings (**Compact context at (tokens)**, accepts `200000`, `200,000` or `200k`, with a help line on the trade-off). The detail page lists it when set. Stored in an additive nullable column (migration `93ed3cb727b5`).
- Every Claude Code session the automation runs carries it as a session label: each run's session, sessions a run starts with `sys_session_create`, and the continued session, whose label each automation run brings up to date (reminders leave it alone). Copies of an automation's session drop it.
- `claude-native` writes it into the `autoCompactWindow` setting when its terminal launches. `claude-sdk` receives it with every turn as a compaction `context_management` entry and sets `autoCompactWindow` in the client's settings; a changed or cleared window relaunches the client with its history, the way a changed effort does, and a turn without the entry keeps the current window.
- Every executor-adapter turn now carries an `auto_compact_window` extra, so the Databricks and open-responses executors, which pass their extras to the OpenAI client, treat it as session-only. Labels are parsed as short ASCII numbers only, so a malformed label reads as no window instead of failing event delivery.
- Other harnesses ignore it. Codex's `model_auto_compact_token_limit` could be wired the same way later.
- Docs: `docs/AUTOMATIONS.md` (field, when a change takes effect, rollback) and `feature-map/automation-templates.md`.

## Test Plan

Focused local runs, all passing:

- API: create and PATCH validation (bounds, non-integer, string and bool rejected), round trip, PATCH null clears (`tests/server/integration/test_scheduled_tasks_routes.py`); store round trip; migration upgrade, downgrade and re-upgrade.
- Tools: create and update forward the field (`tests/runner/test_scheduled_task_tool_dispatch.py`).
- Fire path: new sessions get the label; a continued session's label is set, changed, cleared or left alone, and reminders don't touch it (`tests/server/scheduled/test_fire.py`); workers launched from a run's tree get it (`tests/server/integration/test_session_orchestration.py`).
- Executors: the Databricks and open-responses executors don't pass the window to the API (`tests/inner/test_databricks_executor.py`, `tests/inner/test_open_responses_sdk.py`); malformed labels such as `"²"` read as no window (`tests/test_claude_compact_window.py`).
- Transport: the server sends the window on each event and an empty list once cleared; the runner forwards it to the harness; the executor adapter maps it to the executor config.
- claude-sdk: the window reaches the launch settings, a change relaunches the client, a turn without it keeps it (`tests/inner/test_claude_sdk_executor.py`).
- claude-native: the launch metadata reads the label and `augment_claude_args` writes `autoCompactWindow` (`tests/runner/test_app_claude_native_launch_args.py`, `tests/harnesses/claude_native/test_claude_native_bridge.py`).
- Web: `AutomationCompactWindowField.test.tsx` (parsing, accessible help, invalid state), dialog create/edit/clear/invalid cases, API client mapping; `tsc -b`.

Manual check: create an automation on a Claude agent with **Compact context at** set to `200k`, run it, and check the session's Claude Code settings carry `"autoCompactWindow": 200000` (claude-native: the `--settings` file on the `claude` command line; claude-sdk: the client's settings).

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

The new UI is one text field with a help line in the dialog's Advanced settings; covered by component tests.

## Type of change

- [ ] Bug fix
- [x] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [x] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

No browser E2E: the field is covered at the component and dialog level, and the session settings at the harness level for both Claude harnesses.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Automations can cap the context at which their Claude Code sessions auto-compact (`compact_window_tokens`, Advanced settings → Compact context at), so long-running automation sessions cost less per turn.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

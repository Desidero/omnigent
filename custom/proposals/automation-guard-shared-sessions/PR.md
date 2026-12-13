<!-- Draft PR body for the automation-guard-shared-sessions series; title: fix(automations): follow the private-session rule for agent automation changes -->
> Status: not filed.

## Related issue

Closes #TODO

## Summary

Automations run as their owner, so they follow the same rule as the owner's memory, spaces and workflows: a session shared with edit access can't change its owner's automations.

`require_owned_session(private=True, owner_private=True)` keeps a session shared with edit access (directly, through its parent session, through the session a side chat was opened from, or through its project) from reaching its owner's memory, spaces, workflows and Slack forwarding. The automation routes only checked that the calling session is owned. This change applies the same check to them:

- `require_agent_origin` takes `private=True` and checks the source with `require_owned_session(private=True, owner_private=True)`. Inbox posts keep the default.
- The scheduled-task routes call it through one helper on create (which clone shares), update, run-now and delete, so event-triggered automations and a switch to events are covered too. `PATCH /v1/scheduled-tasks/{id}/trigger-subscription` (`sys_trigger_subscription_update`), where the session a trigger continues narrows or mutes it, checks it as well. Requests with neither the source-session header nor a runner token, such as the web UI's, keep their existing rules.
- The runner's `sys_scheduled_task_delete` sends the source-session header, as create and update already do.
- A runner that sends its tunnel token without naming a session is checked against every open session it serves. The request is refused when one of them is shared with edit access, when the runner serves none or more than the origin resolver reads, or when the server uses a tunnel-token allow-list. An archived or closed ancestor does not refuse the call by itself.
- The proactive agent's settings, prompt and run-now routes refuse requests a runner sends for an agent. No agent tool calls them.
- **Timers.** Session timers and loops are scheduled tasks that send into a session. An agent's own session's timers keep working whatever its sharing; setting, stopping or cancelling another session's timer or loop needs a calling session that is not shared with edit access. The runner's `sys_timer_set` and `sys_timer_cancel` now name the calling session; for a runner that names none, the target session's own sharing does not count.
- **Workflows.** Automations load a saved workflow's steps when they run. Workflow writes already refuse a named source session shared with edit access; a runner that names no session is now checked against the sessions it serves, as above.
- The runner's clean-up delete of a reminder the server scheduled for another time names the calling session too.

`sys_reminder_set` uses the create route, so it is refused from a session shared with edit access too. `docs/AUTOMATIONS.md` and `docs/session-journal.md` document the rule.

The change is three commits: automations, timers, workflows.

## Test Plan

- `tests/server/routes/test_agent_origin.py::test_a_private_origin_refuses_a_source_others_can_edit` pins the check itself: a source shared with edit access directly, through its parent or through a side chat's source is refused, named and token-only, and read-only sharing is not.
- `tests/server/integration/test_scheduled_task_session_triggers.py::test_an_agent_changes_event_triggers_only_from_a_session_others_cannot_edit` covers creating an event trigger, switching a task to events and the trigger-subscription edit, at no grant, read and edit.
- `tests/server/integration/test_scheduled_tasks_routes.py`: `test_agents_change_automations_only_from_sessions_without_editors` drives create, update, run-now and delete through the runner's tools from an owned session, a child, a side chat and an automation's run session, at no grant, read and edit; `test_agents_clone_automations_only_from_sessions_without_editors` covers clone; `test_runners_naming_no_session_change_automations_only_when_theirs_are_private` covers token-only calls.
- `test_agents_reach_another_sessions_timers_only_from_private_sessions` (same file) sets, stops and cancels a loop in a private session from a session shared with edit access on the same runner, named and token-only, and checks the shared session's own timers still work; `test_runners_naming_no_session_change_workflows_only_when_theirs_are_private` covers workflow create, update and delete.
- `tests/server/test_factory_access.py::test_a_session_a_project_shares_for_editing_cannot_change_its_owners_automations` covers sharing through a Factory project, named and token-only, with a read-only control, and checks a refused Run now starts nothing.
- `tests/server/routes/test_proactive_agent_settings_routes.py::test_agents_cannot_change_either_setting` and `tests/server/test_proactive_agent_admin.py::test_admin_routes_require_an_admin` cover the proactive agent's routes.
- `tests/runner/test_scheduled_task_tool_dispatch.py` and `tests/runner/test_tool_dispatch_timer.py` check that the delete, the reminder clean-up and the timer calls name the calling session.
- `uv run pytest tests/server/routes/test_agent_origin.py tests/server/integration/test_scheduled_task_session_triggers.py tests/server/integration/test_scheduled_tasks_routes.py tests/server/integration/test_session_orchestration.py tests/server/integration/test_session_journal_routes.py tests/runner/test_scheduled_task_tool_dispatch.py tests/runner/test_tool_dispatch_timer.py tests/server/routes/test_proactive_agent_settings_routes.py tests/server/test_proactive_agent_admin.py tests/server/test_proactive_agent.py tests/server/test_factory_access.py`

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [ ] Unit tests added / updated
- [x] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

An agent in a session shared with edit access can no longer create, change, run or delete its owner's automations, or reach another session's timers, matching the rule for messaging and launching sessions.

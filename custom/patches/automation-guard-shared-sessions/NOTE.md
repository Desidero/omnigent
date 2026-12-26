# automation-guard-shared-sessions

Needs: none
Covers: 4a1d7a9c6160ef77

Automations run as their owner, so they follow the same rule as the owner's
memory, spaces and workflows: a session shared with edit or comment access can't change
its owner's automations. An agent in such a session (shared directly, through
its parent session, through the session a side chat was opened from, or
through its project) can no longer create, clone, update, run or delete an
automation, event-triggered ones included, edit the subscription of the
trigger that continues it, or set or cancel another session's timers; its own
session's timers keep working. A runner that names no calling session is
checked against every open session it serves, for automations, timers and
workflow writes, since automations run saved workflows. The proactive agent's
settings, prompt and run-now routes refuse requests sent for an agent. The web
UI and direct REST calls are unchanged.

- **Turn on:** on by default; there is no setting. `sys_reminder_set` is
  refused from such a session too, since it uses the same create route.
- **Docs:** "Sessions shared with edit or comment access" in
  [Automations](../AUTOMATIONS.md); `sys_workflow_save` in
  [Session journal](../session-journal.md).
- **Upstream:** not proposed upstream yet.

## Must hold

- An agent's create, clone, update, run-now or delete of an automation (event-triggered ones and a switch to events included), and its `PATCH /v1/scheduled-tasks/{id}/trigger-subscription`, get a 403 when its source session is shared with edit or comment access, directly, through its parent session, the session a side chat was opened from, or its project; read-only sharing does not count, so an automation's own run session can still manage automations. A refused run-now starts no run.
- The rule holds for Factory roles too: upstream lets the Lead and roles manage their own automations without a prompt, but not from a session shared this way, a shared project's included. The refusal comes before the request's own checks and costs one more project read.
- Requests that carry neither the source-session header nor a runner tunnel token (the web UI, direct REST calls) keep their existing rules.
- The runner names the calling session on `sys_scheduled_task_delete`, a reminder's clean-up delete, `sys_timer_set` and `sys_timer_cancel`, as create and update already do.
- A runner that sends its tunnel token without the header is checked against every open session it serves: refused when one is shared with edit or comment access, when it serves none, when it serves more than the origin resolver reads, or when the server uses a tunnel-token allow-list; an archived or closed ancestor in a chain does not refuse the call by itself.
- Setting, stopping or cancelling another session's timer or loop needs a private calling session; a session's own timers work whatever its sharing. For a runner that names no session, the target's own sharing does not count.
- Workflow create, update and delete from a runner that names no session follow the runner check above; named sessions keep upstream's check.
- The proactive agent's settings, prompt and run-now routes return 403 to any request a runner sends for an agent, from private sessions and administrators too.
- Known limit: `sys_reminder_set` uses the create route, so it is refused from a session shared with edit or comment access; `sys_scheduled_task_list` is not affected.

## Key code

- `omnigent/server/routes/_agent_origin.py`: `require_agent_origin`, `_require_private_source`, `_require_private_runner`, `require_agent_session_target`, `require_private_unnamed_runner`
- `omnigent/server/routes/scheduled_tasks.py`: `_require_private_agent_origin`, `_require_timer_source`, `update_trigger_subscription`
- `omnigent/server/workflows.py`: `_writer`
- `omnigent/server/routes/proactive_agent_settings.py`: `require_person`
- `omnigent/runner/tool_dispatch.py`: `_execute_scheduled_task_tool`, `_reminder_schedule_mismatch`

## Tests

- `tests/server/routes/test_agent_origin.py::test_a_private_origin_refuses_a_source_others_can_edit`
- `tests/server/integration/test_scheduled_task_session_triggers.py::test_an_agent_changes_event_triggers_only_from_a_session_others_cannot_edit`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_agents_change_automations_only_from_sessions_without_editors`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_runners_naming_no_session_change_automations_only_when_theirs_are_private`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_agents_clone_automations_only_from_sessions_without_editors`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_agents_reach_another_sessions_timers_only_from_private_sessions`
- `tests/server/integration/test_scheduled_tasks_routes.py::test_runners_naming_no_session_change_workflows_only_when_theirs_are_private`
- `tests/server/test_factory_access.py::test_a_session_a_project_shares_for_editing_cannot_change_its_owners_automations`
- `tests/server/routes/test_proactive_agent_settings_routes.py::test_agents_cannot_change_either_setting`
- `tests/server/test_proactive_agent_admin.py::test_admin_routes_require_an_admin`
- `tests/runner/test_scheduled_task_tool_dispatch.py::test_reminder_scheduled_for_another_time_is_deleted`
- `tests/runner/test_tool_dispatch_timer.py::test_timer_cancel_deletes_a_saved_timer_on_the_server`

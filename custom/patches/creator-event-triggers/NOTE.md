# creator-event-triggers

Needs: none
Covers: 070035943237d364

A session that starts independent sessions can be told when they finish, fail or
ask something, through one of upstream's event automations that continues it. This
now also works when such a worker coordinates workers of its own: before, its
creator stopped hearing that it finished as soon as it had an automation too. The
agent tools say how to set the automation up. An event recorded before a server
restart is still delivered, and it starts a creator that has stopped.

- **Turn on:** needs the `session_triggers` feature. A session creates the
  automation once with `sys_scheduled_task_create` (the user approves it):
  `session_mode` `continue`, `session_id` and `trigger_config.created_by_session_id`
  both its own ID, events `turn.completed`, `turn.failed` and `input.requested`.
- **Known limits:** a creator hears each turn of its direct workers that ends,
  including one a person prompted or one that ends to wait for a command. While it
  is busy, events wait up to five minutes. An event not yet recorded when the
  server crashes is lost. A sub-agent can't be continued, so it can't be told. The
  automation is listed on the Automations page.
- **Docs:** [session triggers](../../omnigent/server/scheduled/README.md#session-triggers)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## Must hold

- A task that continues a session and names it as the creator fires for the routine events of a session it created, also when an event automation continues that session.
- It never fires for its own session, that session's sub-agents, its creator, or its workers' workers.
- Every other task still ignores routine events of sessions an event automation created or continues.

## Key code

- `omnigent/server/scheduled/session_triggers.py`: `_reports_to_creator`, `_record_for_task`

## Tests

- `tests/server/scheduled/test_session_triggers.py::test_a_creator_hears_its_workers_up_through_nested_coordinators`
- `tests/server/scheduled/test_session_triggers.py::test_only_a_creators_own_watcher_hears_another_automations_session`
- `tests/server/scheduled/test_session_triggers.py::test_a_recorded_worker_event_outlives_a_restart`

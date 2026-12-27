# creator-event-triggers

Needs: none
Covers: 30e02d9e77e2389d

A session is told when an independent session it created comes to rest: finished,
failed or waiting for an answer. Nothing is set up and nothing asks for approval.
Before, it had to look for itself, and often noticed long after. The server saves a
hidden one-shot session timer on the creator, so a notice survives a restart and
starts a creator that has stopped. Several finishes arrive as one short message.

- **Turn on:** on by default where the `session_timers` and `session_triggers`
  features are. A creator opts out per worker with `notify_creator: false` on
  `sys_session_create`.
- **Known limits:** a notice is lost if the server stops while sending it, and can
  arrive twice if a send failed late. Creators that are sub-agents or side chats get
  none. A finish waits at most 30 minutes for background work or the worker's own workers. When a person and the
  creator both asked for something, the worker's own follow-up turns count for whoever
  wrote last.
- **Docs:** [notices to a creator](../../omnigent/server/scheduled/README.md#notices-to-a-creator)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## Must hold

- A creator hears once of each finish of work it asked for, about a minute after the worker came to rest, unless the worker reported it itself.
- Once its request was answered, turns that a person or another session starts in the worker send nothing until the creator writes again.
- Failures and questions in work the creator waits for don't wait the minute.
- Agents still can't create automations without the approval that needed before.

## Key code

- `omnigent/server/scheduled/worker_notices.py`: `record`, `_creators_work`, `_state`, `send`
- `omnigent/server/scheduled/session_triggers.py`: `_record`
- `omnigent/server/scheduled/fire.py`: `_fire_timer`, `_defer_notice`

## Tests

- `tests/server/scheduled/test_worker_notices.py`
- `tests/runner/test_session_orchestration.py::test_create_sends_only_an_opt_out_of_creator_notices`
- `tests/server/integration/test_session_orchestration.py::test_scheduled_origin_allows_new_controls_children_and_reads`

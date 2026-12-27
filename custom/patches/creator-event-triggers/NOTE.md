# creator-event-triggers

Needs: none
Covers: 5ca7a0ae27d18bc0

A session is told how the independent sessions it created are doing: which failed, wait
for a person, or came to rest after work it gave them. Nothing is set up and nothing asks
for approval. Before, it had to look for itself, and often noticed long after. A creator's
message opens a request per worker, a server-owned label on the creator; one hidden
repeating session timer per creator looks at the workers' current state and sends one
short message of fixed text. Lost or repeated events and restarts only change the timing.

- **Turn on:** on by default where the `session_timers` and `session_triggers`
  features are. Turned off, nothing is recorded or promised and a saved timer ends itself.
- **Known limits:** a server that dies right after sending tells the creator twice. Any
  message of a worker to its creator closes the request, a progress report too. Work that
  never ends, such as a dev server left in the background, keeps a worker from being told
  as at rest. Creators that are sub-agents or side chats are told nothing.
- **Docs:** [notices to a creator](../../omnigent/server/scheduled/README.md#notices-to-a-creator)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## Must hold

- A creator is told once per request: when the worker failed, or was at rest for a minute with nothing of its own still running, unless the worker messaged it first.
- Once a request is closed, nothing that happens in the worker is told until the creator writes again.
- A failure or a question doesn't wait the minute, and a failure is told even if a new turn has started.
- The message holds no text a worker wrote except its title, quoted on one line.
- Sessions nobody awaits cost no transcript read and no timer read at a turn's end.
- Agents still can't create automations without the approval that needed before.

## Key code

- `omnigent/server/scheduled/worker_notices.py`: `_judge`, `check`, `message_accepted`, `observe`
- `omnigent/server/scheduled/session_triggers.py`: `creator_notices`, `_record`
- `omnigent/server/scheduled/fire.py`: `_fire_timer`, `_send_prompt`
- `omnigent/server/routes/sessions/routes_events.py`: `_post_event_impl`

## Tests

- `tests/server/scheduled/test_worker_notices.py`
- `tests/server/integration/test_session_orchestration.py::test_only_delivered_messages_open_and_close_a_creators_request`
- `tests/server/integration/test_session_orchestration.py::test_creating_a_worker_says_whether_its_creator_will_hear`

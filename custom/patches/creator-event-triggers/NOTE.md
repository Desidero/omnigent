# creator-event-triggers

Needs: none
Covers: e43f8108cd7acb19

A session is told how the independent sessions it created are doing with the work it gave
them: which failed, wait for a person, came to rest, haven't started, or have ended their
turn with work still going. Nothing is set up and nothing asks for approval. Before, it had
to look for itself, and often noticed long after. A creator's message opens a request per
worker, a server-owned label on the creator; one hidden repeating session timer per creator
looks at the workers' current state and sends one short message of fixed text.

- **Turn on:** `OMNIGENT_FEATURES=creator_notices,session_timers,session_triggers` on the
  server (`creator_notices` is off by default). **Turn off:** remove it; each saved timer
  then drops its creator's requests and ends unsent. Before a rollback to a server without
  this series, turn it off and wait 5 minutes (30 if a creator is unreachable): such a
  server would send the timer's bare first line at every firing.
- **Also changes, feature on or off:** a session with a watch or a timer under 2 minutes set
  shows as having background work: the runner counts them in the report it already sends.
- **Known limits:** a server that dies right after sending tells the creator twice, one that
  dies between accepting a message and saving its request tells nothing. A worker that writes
  "started" and later ends quietly isn't told of, nor is a failed one started again after its
  request closed. One that never starts or loops is told of once, then looked at every 5
  minutes for good. Creators that are sub-agents or side chats are told nothing, no worker
  can opt out, and watches need a runner with this series. The docs list the rarer ones.
- **Docs:** [notices to a creator](../../omnigent/server/scheduled/README.md#notices-to-a-creator)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## Must hold

- `_PHASES` is the whole rule for what is told and when; a line is told once per request, a new failure or question again.
- Only rest closes a request with a message; a failure closes it silently a minute after nothing is pending anymore. A worker that wrote to its creator is not told as at rest, but its failures and questions still are.
- A worker with background work, a sub-agent, an own worker, or an own timer, watch or reminder pending is never told as at rest, and is never left untold for more than about half an hour either, however often it wakes itself.
- The runner reports a session's timers and watches together with its harness's own background work, so the end of one never hides the other; they don't keep an idle pane.
- A request whose message still waits, or that shows no turn and no item after the message, is never told as finished; a rename, an old failure or an item of the same second is no sign of a start.
- A question is told only after it has waited 2 minutes.
- A failure is told even if a new turn has started, and the recovered turn's finish after it.
- Only text the creator's input policies saw is sent, and only if the creator's owner and state still allow it.
- Once a request is closed, nothing that happens in the worker is told until the creator writes again.
- A request opened while the timer stops still has a timer.
- The message holds no text a worker wrote except its title, quoted on one line.
- Sessions nobody awaits cost no transcript read and no timer read at a turn's end.

## Key code

- `omnigent/server/scheduled/worker_notices.py`: `_PHASES`, `_phase`, `check`, `sending`, `observe`, `settle`
- `omnigent/server/scheduled/session_triggers.py`: `creator_notices`, `notify`
- `omnigent/server/scheduled/fire.py`: `_fire_timer`, `_send_prompt`, `_check_timer_wake`
- `omnigent/server/feature_flags.py`: `CREATOR_NOTICES`
- `omnigent/runner/app.py`: `_report_wakes`, `note_work`
- `omnigent/server/routes/sessions/routes_events.py`: `_post_event_impl`

## Tests

- `tests/server/scheduled/test_worker_notices.py`
- `tests/runner/test_background_work_reports.py`
- `tests/harnesses/codex_native/forwarder/test_background_work.py`
- `tests/server/integration/test_session_orchestration.py::test_only_delivered_messages_open_and_answer_a_creators_request`

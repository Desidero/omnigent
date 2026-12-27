# creator-event-triggers

Needs: none
Covers: cc379872f81482c6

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
- **Known limits:** a server that dies right after sending tells the creator twice, one that
  dies between accepting a message and saving its request tells nothing. A failure whose
  event is lost and that another turn follows is told only as that turn's finish. Timers
  that live in a worker's runner (under 2 minutes) aren't seen. A worker whose host died in
  mid-turn counts as working. A session that continues in a new one isn't followed there.
  Creators that are sub-agents or side chats are told nothing, and no worker can opt out.
- **Docs:** [notices to a creator](../../omnigent/server/scheduled/README.md#notices-to-a-creator)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## Must hold

- `_PHASES` is the whole rule for what is told and when; a line is told once per request, a new failure or question again.
- Only rest closes a request with a message. A worker that wrote to its creator is not told as at rest, but its failures and questions still are.
- A worker with background work, a sub-agent, an own worker or an own saved wake pending is never told as at rest, and is never left untold for more than about half an hour either.
- A request whose message still waits, or that shows no turn and no new item, is never told as finished; a rename or an old failure is no sign of a start.
- A failure is told even if a new turn has started, and the recovered turn's finish after it.
- Only text the creator's input policies saw is sent, and only if the creator's owner and state still allow it.
- Once a request is closed, nothing that happens in the worker is told until the creator writes again.
- A request opened while the timer stops still has a timer.
- The message holds no text a worker wrote except its title, quoted on one line.
- Sessions nobody awaits cost no transcript read and no timer read at a turn's end.
- Agents still can't create automations without the approval that needed before.

## Key code

- `omnigent/server/scheduled/worker_notices.py`: `_PHASES`, `_phase`, `check`, `message_accepted`, `observe`, `settle`
- `omnigent/server/scheduled/session_triggers.py`: `creator_notices`, `notify`
- `omnigent/server/scheduled/fire.py`: `_fire_timer`, `_send_prompt`, `_check_timer_wake`
- `omnigent/server/feature_flags.py`: `CREATOR_NOTICES`
- `omnigent/server/routes/sessions/routes_events.py`: `_post_event_impl`

## Tests

- `tests/server/scheduled/test_worker_notices.py`
- `tests/server/integration/test_session_orchestration.py::test_only_delivered_messages_open_and_answer_a_creators_request`
- `tests/server/integration/test_session_orchestration.py::test_creating_a_worker_says_whether_its_creator_will_hear`

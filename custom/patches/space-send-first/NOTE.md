# space-send-first

Needs: space-named-sessions
Covers: 43a7ddbccf735155

A click in a space no longer waits for its session to start. A session that has
stopped took many seconds to answer, and closing the page meanwhile could lose
the rest of the send. Now the server answers after at most a second, wakes the
session and delivers the message by itself.

- **Turn on:** nothing to do. The web app asks for it with a header on each send from a space;
  messages typed in a chat are unchanged.
- **Known limits:** a session that can't be started after the answer already has the action, so it
  doesn't go to the space session instead: that chat shows the message with an error and the action
  turns interrupted. A server that crashes in those seconds loses the message, and the action turns
  interrupted. With several servers, only the one waking the session shows the action as queued
  for longer than two minutes.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("A session that has stopped") and
  [API.md](../../omnigent/server/API.md) (`x-omnigent-answer-early`).
- **Upstream:** to be proposed after `space-named-sessions`; not drafted yet.

## Must hold

- What is refused (an offline host, an input policy, a closed session) is answered as without the
  header, so it can still be handed over.
- After an early answer the message arrives once, before later ones to that session, or an error
  there says it didn't or may not have, also when the server is stopped.
- A session at work keeps that status when a message to it fails, and no message text is logged.
- Two sends to one session at the same moment never wait for each other.
- Until the session takes the message its action shows as queued, for at most ten minutes.

## Key code

- `omnigent/server/early_delivery.py`: `deliver_with_early_answer`,
  `unstarted_names`, `finish_early_deliveries`
- `omnigent/server/routes/sessions/routes_events.py`: `_record_undelivered_message`, `early`
- `omnigent/spaces/progress.py`: `unstarted`
- `web/src/spaces/host/spaceSession.ts`: `deliverMessage`

## Tests

- `tests/server/test_early_delivery.py`
- `tests/server/integration/test_session_host_launch.py`
- `tests/spaces/test_space_progress.py`
- `web/src/spaces/host/spaceSession.test.ts`

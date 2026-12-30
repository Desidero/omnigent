# space-named-sessions

Needs: space-action-filter, space-hand-over, space-item-links
Covers: 40320f45da2939a6

A space's page can send an action to several of the viewer's sessions by name,
each with its own params, from one click. Before, everything went to the one
space session, which had to pass it on. What can't go to its session (not
allowed, gone, offline) goes to the space session instead.

- **Turn on:** the page calls `client.agent.requestEach(action, requests)`. The viewer
  allows each session once per space; Space details takes it back. Upgrade hosts too: their
  agents need the new space skill.
- **Known limits:** one click covers one call of up to 10 sessions. A retry after a lost
  answer can bring the same session the same message twice, with the same action ID.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("One click may also send") and the space
  skill's [SDK reference](../../omnigent/resources/skills/space/references/sdk.md) and
  [named sessions](../../omnigent/resources/skills/space/references/named-sessions.md).
- **Upstream:** to be proposed from `feat/space-named-sessions`; not drafted yet.

## Must hold

- A request goes to a second session only when no other one may have it. Who does it and who may have it are one value in its ledger entry, replaced only at the version read.
- The server records a send before the message leaves, and checks the Allow and the session then.
- An Allow covers later versions only in a space the viewer owns.
- Only the requester sees which session a request names or is with.
- The same key always finds the same entry; requests for a named session are never joined.
- A closed session gets no actions, but can still show a space.

## Key code

- `omnigent/spaces/service.py`: `send_action`, `hand_over_action`, `_change_action`, `allow_action_sessions`
- `omnigent/spaces/progress.py`: `available`, `can_show`
- `omnigent/runner/space_tools.py`: an operation ID counts per session
- `web/src/spaces/host/spaceSession.ts`: `requestSpaceActionEach`, `dispatchEach`, `inTurn`
- `web/src/spaces/host/SpaceFrame.tsx`: `askSendAccess`

## Tests

- `tests/spaces/test_space_progress.py`
- `tests/server/routes/test_spaces_routes.py`
- `tests/runner/test_space_tool_dispatch.py`
- `web/src/spaces/host/spaceSession.test.ts`
- `web/src/spaces/host/SpaceFrame.test.tsx`

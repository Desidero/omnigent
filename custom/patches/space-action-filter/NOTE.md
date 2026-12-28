# space-action-filter

Needs: none
Covers: 15f0ef6eff156c26

A space session reads its action list after every restart, and the list only
grows. Agents now get just their own user's unfinished actions unless they ask
for more, updating an action returns only its ID, state and version, and the
`Space action` message carries the version, so the first update needs no list.

- **Turn on:** on by default. A host on an older version keeps the long lists until it is updated.
- **Docs:** "Action ledger" in [SPACES.md](../../designs/SPACES.md) and
  "Working as a space session" in the
  [space skill](../../omnigent/resources/skills/space/SKILL.md).
- **Upstream:** proposed from `feat/space-action-filter`; pull request drafted, not opened yet.

## Must hold

- `GET /v1/spaces/{id}/actions` without `state` and `yours` answers as upstream does.
- The filter uses the recorded state, never the derived progress, so a restarted session finds interrupted work.
- Filtered-out entries don't count towards the page's limit; a page can be short or empty and still continue.
- The skill and the tool descriptions stay within the sizes `tests/spaces/test_space_skill.py` allows.

## Key code

- `omnigent/spaces/actions.py`: `matches_state`, `ACTION_STATE_FILTERS`
- `omnigent/spaces/service.py`: `list_actions`
- `omnigent/runner/space_tools.py`: `_run`
- `web/src/spaces/host/spaceSession.ts`: `spaceActionMessage`

## Tests

- `tests/spaces/test_space_service.py::test_the_ledger_can_be_narrowed_to_unfinished_actions`
- `tests/runner/test_space_tool_dispatch.py`
- `tests/spaces/test_space_skill.py`
- `web/src/spaces/host/spaceSession.test.ts`

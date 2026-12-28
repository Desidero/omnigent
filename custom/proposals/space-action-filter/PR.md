# feat(spaces): list only open actions and shorten action updates

## Summary

A space session reads its action ledger with `sys_space_action_list` when it starts and after every
restart or compaction. The ledger only grows, the list has no filter and runs oldest first, so each
read returns every finished action with its full params before it reaches the open ones.
`sys_space_action_update` also echoes the whole entry back. In one session, 17 calls returned about
64,000 characters.

- `GET /v1/spaces/{id}/actions` takes `state` (`open` or one state) and `yours`. Without them it
  answers as before. The filter runs inside the page read, so finished entries don't use up the page.
- `sys_space_action_list` lists the caller's own unfinished actions by default; `state: "all"` and
  `yours: false` widen it. `open` goes by the recorded state, so interrupted work still shows.
- `sys_space_action_update` returns the ID, state and version.
- The `Space action` message carries the entry's `version`, so the first update needs no read.

## Test Plan

- `pytest tests/spaces tests/runner/test_space_tool_dispatch.py tests/server/routes/test_spaces_routes.py`
- `vitest run src/spaces/host/spaceSession.test.ts`

## Demo

N/A

## Type of change

- [x] Feature

## Test coverage

- [x] Unit tests added / updated

## Release notes

- [ ] Yes
- [x] No

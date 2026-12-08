<!-- Draft PR body for the factory-updates-ws-close series; title: fix(factory): close a dropped Factory updates socket quietly -->
> Status: not filed. Branch `fix/factory-updates-ws-close` is pushed; a bug fix needs an upstream issue first.

## Related issue

Closes #TODO (issue to be opened)

## Summary

When a client drops the Factory updates websocket (`/v1/factory/updates`), the handler's final `websocket.close()` logs a traceback ending in `starlette.websockets.WebSocketDisconnect`. The close was wrapped in `contextlib.suppress(RuntimeError)`, which covers a socket that already sent its close. When the transport is already gone, the ASGI server's send fails and Starlette raises `WebSocketDisconnect(code=1006)` instead, which escaped the handler.

The close now suppresses `WebSocketDisconnect` as well, as the terminal bridges already do (`omnigent/terminals/control_bridge.py`, `omnigent/terminals/ws_common.py`).

## Test Plan

- `tests/server/routes/test_factory_ticket_updates_ws.py::test_closing_a_socket_the_client_already_dropped_is_quiet` drives the endpoint with a socket whose client is gone (receive, send and close all raise `WebSocketDisconnect`) and checks that the handler closes it once and returns. `TestClient` cancels the handler when its client leaves, so it never reaches that close. The test fails without the fix.
- `uv run pytest tests/server/routes/test_factory_ticket_updates_ws.py`: 10 passed.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

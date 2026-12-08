# factory-updates-ws-close

Needs: none
Covers: 7c6dcc93097818c3

When a client drops the Factory updates websocket, the server closes it
without logging a `WebSocketDisconnect` traceback.

- **Turn on:** on by default.
- **Docs:** none (log noise only; no setting or documented behavior changes).
- **Upstream:** proposed from `fix/factory-updates-ws-close` (pull request not opened yet).

## Must hold

- The handler's final `websocket.close()` suppresses `WebSocketDisconnect` (the peer is already gone) as well as `RuntimeError` (a close was already sent), so it raises nothing out of the endpoint.

## Key code

- `omnigent/factory/ticket_updates.py`: `create_updates_router`, `factory_updates`

## Tests

- `tests/server/routes/test_factory_ticket_updates_ws.py::test_closing_a_socket_the_client_already_dropped_is_quiet`

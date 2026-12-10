# fix(mcp-registry): bound connection tests and fail requests a service accepts with 202

## Related issue

Closes #

<!-- File issue.md first (bug fix), then put its number here. -->

## Summary

ELI5: "Test connection" in Settings → MCP could spin for a minute or more and then say only "MCP request timed out; completion is unknown". One cause is a service that accepts the `initialize` request with an empty HTTP 202 and never answers it; the other is any stall that the test simply waited out.

- **Cause 1: 202 to a request.** Streamable HTTP answers a JSON-RPC *request* with JSON or an event stream; 202 Accepted is only for notifications and responses. The MCP Python client (`mcp/client/streamable_http.py`, `_handle_post_request`) returns silently on a 202 to any POST and keeps waiting for an answer that cannot come. We saw a service answer `initialize` with 202 and no body after about a second; the test then waited the service's full `timeout` (60 s by default). A retry a minute later got the normal 200/202/200 sequence and passed in under a second.
- **Fix 1.** The registry's `httpx` client gets a response hook: a POSTed JSON-RPC request (it has `id` and `method`) answered with 202 fails at once. It is reported as `kind="unanswered"`: "MCP service accepted the initialize request (HTTP 202) but never answered it; completion is unknown. Try again; if it keeps happening, check the service." This covers agent tool calls too. A 202 to a notification or response is accepted as before.
- **Cause 2: no bound on a test.** `POST /v1/mcp-registry/services/{id}/test` ran the credential lookup (including a possible OAuth refresh) *before* the service's `timeout` started. That timeout defaults to 60 s and can be up to 300 s. Closing the MCP session sends a `DELETE` that can wait the full timeout again, so a slow close could turn a successful discovery into a failure.
- **Fix 2.** The test route now calls a new `McpRegistry.probe`. One budget of `min(service.timeout, 25 s)` covers the credential lookup, discovery and the session close, so an interactive test answers in under half a minute.
  - The probe turns off the SDK's own session close and sends its own `DELETE`. That close is bounded by what is left of the budget, at most 5 s. If it does not finish, the tools already found are still returned.
  - A token refresh that is still running when the budget ends keeps running in the background, so a rotated refresh token is still saved.
  - When the budget runs out, the route returns **504** with "MCP connection test did not finish within N seconds, so the connection status is unknown…".
  - Agent tool calls and tool listing (`execute`) keep the service's full timeout and are otherwise unchanged.
- **Web.** A new `testRegistryService` aborts the request after 30 s, a little above the server's budget. An abort, or a 504 without a JSON body (a gateway's own page), shows "Test timed out before the server answered; the result is unknown." A JSON error from the server is shown as before; any other non-JSON error is still "MCP registry request failed".
- **Docs.** `designs/MCP_REGISTRY_API.md` describes the 504, the test budget and the 202 handling.

A separate PR, from `fix/mcp-registry-rpc-errors`, reports a service's JSON-RPC error instead of the generic "MCP request failed" text; it is independent of this one.

## Test Plan

- `tests/server/test_mcp_registry.py`:
  - `test_request_accepted_without_an_answer_fails_without_waiting` has two cases, a 202 to `initialize` and a 202 to `tools/list`. Each must fail with `kind="unanswered"` and the method name well inside the test's wait, and log `failure=unanswered`. With the hook removed, both cases fail (they wait out the budget).
  - `test_connection_test_budget_covers_credential_lookup_and_discovery` has three cases: a slow credential lookup, a stalled `tools/list`, and a stalled `tools/list` followed by a stalled `DELETE`. Each case must fail with the timeout message inside the budget. The slow lookup must keep running and settle afterwards.
  - `test_connection_test_keeps_discovered_tools_when_session_close_hangs` checks that a hanging `DELETE` still returns the tools, and that the close carries `mcp-session-id`.
  - `test_connection_test_preserves_safe_upstream_diagnosis` covers 502 for an HTTP failure and 504 for a timeout.
- `web/src/lib/mcpRegistry.test.ts`: a non-JSON 504 and a request that stalls until the 30 s abort both report the unknown result; a non-JSON 502 is a plain failure. A JSON `detail` is shown as before, and the timer is always cleared.
- `web/src/components/McpRegistry.test.tsx`: the existing success and failure cases now go through `testRegistryService`.
- Ran `pytest tests/server/test_mcp_registry.py tests/server/integration/test_mcp_gateway.py tests/server/integration/test_mcp_gateway_auth.py` (98 passed) and `vitest run src/lib/mcpRegistry.test.ts src/components/McpRegistry.test.tsx` (22 passed), plus pre-commit on the changed files.

Manual check:

1. Point a registry service at a small local MCP endpoint that answers `initialize` with `202` and an empty body. Click **Test connection** in Settings → MCP. Within a second or two you should see "MCP service accepted the initialize request (HTTP 202) but never answered it…", not a minute-long spinner.
2. Make the endpoint answer `initialize` normally but never answer `tools/list`. After about 25 s you should see "MCP connection test did not finish within 25 seconds…".
3. A healthy service still lists its tools.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [x] UI / frontend change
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

The fake MCP upstream in the unit tests answers or stalls specific requests, so these cases need no network or browser.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

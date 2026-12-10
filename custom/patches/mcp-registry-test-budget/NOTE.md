# mcp-registry-test-budget

Needs: mcp-registry-tool-patterns, mcp-sign-in-status, mcp-registry-rpc-errors
Covers: 10b13f9bf5088bad

**Test connection** in Settings → MCP no longer waits a minute or more on a
service that stalls. A service that answers a JSON-RPC request (such as
`initialize`) with an empty HTTP 202, which streamable HTTP allows only for
notifications and responses, fails at once with "MCP service accepted the …
request (HTTP 202) but never answered it", for tests and agent tool calls
alike; before, the MCP client waited out the service's whole `timeout`. Any
other stall is bounded by one budget: the service's `timeout` capped at 25
seconds, covering the credential lookup, discovery and the session close. A
test that runs out of time returns 504 saying the status is unknown. If
Settings gets no answer within 30 seconds, or gets a gateway's non-JSON 504,
it shows "Test timed out before the server answered; the result is unknown".
Agent tool calls keep the service's full timeout.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** the test endpoint's statuses, budget and 202 handling in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections).
- **Upstream:** proposed from `fix/mcp-registry-test-budget`; no upstream
  issue or pull request yet.

## Must hold

- `POST /v1/mcp-registry/services/{id}/test` answers within `min(timeout, 25)` seconds, plus at most a few seconds of overhead, even when the token refresh, `tools/list` or the session `DELETE` stalls. A timeout returns 504 with a JSON `detail`.
- Discovered tools are returned even when the session close does not finish. The close is bounded by the time left in the budget, and by 5 seconds.
- A token refresh still running when the budget ends is not cancelled, so a rotated refresh token is saved.
- `execute` (agent tool calls and tool listing through the gateway) keeps `service.timeout` and the SDK's own session close.
- The sign-in-required handling from `mcp-sign-in-status` still applies to the test (400/502 with `sign_in_required: true`). A timeout never sets it.
- A POSTed JSON-RPC request answered with HTTP 202 fails at once with `kind == "unanswered"` (route: 502), for `probe` and `execute`; a 202 to a notification or response is accepted as before.
- Settings shows the unknown-result message for an aborted request or a non-JSON 504, the generic failure for a non-JSON 502, and the server's JSON `detail` otherwise.

## Key code

- `omnigent/server/mcp_registry.py`: `probe`, `_request`, `_end_probe_session`, `PROBE_TIMEOUT_S`, `_reject_unanswered_request`, `_upstream_error`
- `omnigent/server/routes/mcp_registry.py`: `create_mcp_registry_router`
- `web/src/lib/mcpRegistry.ts`: `testRegistryService`, `REGISTRY_TEST_UNKNOWN`
- `web/src/components/McpRegistry.tsx`: `ServiceConnection`

## Tests

- `tests/server/test_mcp_registry.py::test_connection_test_budget_covers_credential_lookup_and_discovery`
- `tests/server/test_mcp_registry.py::test_connection_test_keeps_discovered_tools_when_session_close_hangs`
- `tests/server/test_mcp_registry.py::test_connection_test_preserves_safe_upstream_diagnosis`
- `tests/server/test_mcp_registry.py::test_request_accepted_without_an_answer_fails_without_waiting`
- `web/src/lib/mcpRegistry.test.ts`

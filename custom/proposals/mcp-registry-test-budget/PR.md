# fix(mcp-registry): answer connection tests within one bounded budget

## Related issue

Closes #

<!-- File issue.md first (bug fix), then put its number here. -->

## Summary

ELI5: "Test connection" in Settings → MCP could take longer than a reverse proxy in front of the server is willing to wait. The proxy then gave up with its own 502/504 page, and Settings showed that as a plain failure even when the service was fine.

- **Cause.** `POST /v1/mcp-registry/services/{id}/test` ran the credential lookup (including a possible OAuth refresh) *before* the service's `timeout` started. That timeout defaults to 60 s and can be up to 300 s. Closing the MCP session sends a `DELETE` that can wait the full timeout again, so a slow close could turn a successful discovery into a failure. Behind a proxy with a 30–60 s request timeout, the second of two tests clicked one after the other can wait behind the first and get the proxy's error page.
- **Server.** The test route now calls a new `McpRegistry.probe`. A single budget of `min(service.timeout, 25 s)` covers the credential lookup, discovery and the session close. 25 s leaves room under the 30 s request timeouts that several hosted proxies and load balancers use by default.
  - The probe turns off the SDK's own session close and sends its own `DELETE`. That close is bounded by what is left of the budget, at most 5 s. If it does not finish, the tools already found are still returned.
  - A token refresh that is still running when the budget ends keeps running in the background, so a rotated refresh token is still saved.
  - When the budget runs out, the route returns **504** with "MCP connection test did not finish within N seconds, so the connection status is unknown…".
  - Agent tool calls and tool listing (`execute`) keep the service's full timeout and are otherwise unchanged.
- **Web.** A new `testRegistryService` aborts the request after 30 s. An abort, or a 502/504 without a JSON body (the proxy's own page), shows "Test timed out before the server answered; the result is unknown." instead of "MCP registry request failed". A JSON error from the server is shown as before.
- **Docs.** `designs/MCP_REGISTRY_API.md` describes the 504 and the test budget.

## Test Plan

- `tests/server/test_mcp_registry.py`:
  - `test_connection_test_budget_covers_credential_lookup_and_discovery` has three cases: a slow credential lookup, a stalled `tools/list`, and a stalled `tools/list` followed by a stalled `DELETE`. Each case must fail with the timeout message inside the budget. The slow lookup must keep running and settle afterwards.
  - `test_connection_test_keeps_discovered_tools_when_session_close_hangs` checks that a hanging `DELETE` still returns the tools, and that the close carries `mcp-session-id`.
  - `test_connection_test_preserves_safe_upstream_diagnosis` now covers 502 for an HTTP failure and 504 for a timeout.
  - With the SDK's own close switched back on, the stalled-close cases fail, so the tests catch the bug this fixes.
- `web/src/lib/mcpRegistry.test.ts`: a non-JSON 504 and a request that stalls until the 30 s abort both report the unknown result. A JSON `detail` is shown as before, and the timer is always cleared.
- `web/src/components/McpRegistry.test.tsx`: the existing success and failure cases now go through `testRegistryService`.
- Ran `pytest tests/server/test_mcp_registry.py tests/server/integration/test_mcp_registry.py tests/server/integration/test_mcp_gateway.py tests/server/integration/test_mcp_gateway_auth.py` (121 passed) and `vitest run src/lib/mcpRegistry.test.ts src/components/McpRegistry.test.tsx` (22 passed), plus pre-commit on the changed files.

Manual check: configure a registry service whose MCP endpoint answers `initialize` but never answers `tools/list`, for example a small local server that sleeps. Open Settings → MCP and click **Test connection**. You should get the "did not finish within 25 seconds" message after about 25 s instead of a hang. Behind a proxy with a shorter timeout, you should get "Test timed out before the server answered; the result is unknown."

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

<!-- TODO before posting: attach a screenshot of the card showing the timeout message, or leave the non-visual evidence as is. -->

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

The fake MCP upstream used in the unit tests stalls specific requests, so these cases need no network or browser. Not checked against a real reverse proxy.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

# fix(mcp-registry): report a service's JSON-RPC error instead of a generic failure

## Related issue

Closes #

<!-- File issue.md first (bug fix), then put its number here. -->

## Summary

ELI5: when an MCP service says *why* it refused a request, Omnigent threw the reason away and showed "MCP request failed. Ask the server operator to check diagnostics." Now the user sees the service's error, and a hint when it is about authorization.

- **Cause.** A registry service can answer a request with a JSON-RPC error, for example HTTP 200 with `{"error": {"code": -32603, "message": "BAD_REQUEST: The OAuth token exchange failed ... invalid_grant"}}` from a service that exchanges the user's credential for a third-party token the user has not authorized yet. `ClientSession.initialize()`, `list_tools()` and `call_tool()` raise `mcp.shared.exceptions.McpError` for it. `_upstream_error` in `omnigent/server/mcp_registry.py` only recognises `httpx.HTTPStatusError`, timeouts and `httpx.RequestError`, so `McpError` fell through to `kind="unexpected"`. Test connection showed the generic text after a second, an agent's tool call got the same text, and the log said `failure=unexpected http_status=None`.
- **Fix.** `_upstream_error` maps `McpError` to `kind="rpc"` with `rpc_code` set: "MCP service returned an error (JSON-RPC -32603): <message>." The message comes from the service, so it is cleaned before it is shown:
  - put on one line and cut to 300 characters;
  - the request's own credential is replaced by `[redacted]` wherever it appears, and so are bearer tokens, JWTs, `access_token=`/`refresh_token:`-style values, `code=` values and any run of 40+ token characters.
- **Auth hint.** When the message reads like an authorization failure (`invalid_grant`, `invalid_token`, a failed token exchange, `unauthorized`, `access_denied`, `consent_required`, `login_required`, `interaction_required`), the detail adds what to do for the service's `auth`: reconnect the account (`bearer`/`oauth`), authorize the connection with the service or sign in to GitHub/Databricks again (`github`/`databricks`), or ask the operator (`none`).
- **Logs.** The warning adds `rpc_code=<code>` and keeps `failure=<kind>`; it never logs the message.
- **Docs.** `designs/MCP_REGISTRY_API.md` describes what a JSON-RPC error looks like in the test result and tool-call error.

Independent of the PR from `fix/mcp-registry-test-budget`, which bounds the test and fails a request a service accepts with 202.

## Test Plan

- `tests/server/test_mcp_registry.py`:
  - `test_jsonrpc_error_names_the_service_message_and_an_auth_hint`: a fake upstream answers `initialize` with the token-exchange error above, for `auth` `bearer`, `databricks` and `none`. The error must be `kind="rpc"`, `rpc_code=-32603`, start with the service's message and the matching hint, and the log must carry `failure=rpc ... rpc_code=-32603` but not the message or the token.
  - `test_jsonrpc_error_message_is_trimmed_and_credential_values_are_removed`: a long multi-line message with a bearer token, `access_token=`, a quoted `refresh_token`, a JWT, a `code=` value, a 48-character opaque string and the request's own short credential, quoted on its own. Everything secret is `[redacted]`, the text is cut with "…", and no auth hint is added for "Method not found".
- Ran `pytest tests/server/test_mcp_registry.py tests/server/integration/test_mcp_gateway.py tests/server/integration/test_mcp_gateway_auth.py` (95 passed) plus pre-commit on the changed files.

Manual check: point a registry service at a small local MCP endpoint that answers `initialize` with HTTP 200 and `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"token exchange failed: invalid_grant"}}`. Click **Test connection** in Settings → MCP. You should see "MCP service returned an error (JSON-RPC -32603): token exchange failed: invalid_grant." followed by the hint for the service's `auth`, and the server log should show `failure=rpc ... rpc_code=-32603`.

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

The fake MCP upstream answers with a real JSON-RPC error body through `httpx.MockTransport`, so the SDK's own `McpError` path is exercised without network.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

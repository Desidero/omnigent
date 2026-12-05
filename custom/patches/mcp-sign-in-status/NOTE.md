# mcp-sign-in-status

Needs: none
Covers: 9c60fa7f80253c97

Settings → MCP and the launch picker show each managed MCP service's real
sign-in state for the signed-in user (Connected, Sign in needed, No sign-in
needed, Unavailable, Error) instead of "Connected" whenever a credential row
exists or the service needs none. The state is read from the stored account,
and an expired access token is refreshed first, so a lapsed or revoked sign-in
reads as Sign in needed; the MCP service is not contacted. Every card that
needs a sign-in has a **Sign in** button straight to the right flow (generic
OAuth, the shared GitHub connection, or the Databricks connection with a
workspace field), and a **Test connection** that fails because the credential
is missing or rejected turns into Sign in needed with that button.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** "Sign-in status" in the
  [registry README](../../examples/mcp-registry/README.md#administrator-configuration);
  the catalog fields and the test failure body in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections);
  `managed-mcp-status` in the [composer feature map](../../feature-map/composer.md).
- **Upstream:** not proposed, no contribution branch. No open upstream issue
  or pull request covers the registry's status (searched 2026-12-05); the
  nearest are [#15475](https://github.com/omnigent-ai/omnigent/issues/15475)
  (a 403 state for host MCP servers) and
  [#12654](https://github.com/omnigent-ai/omnigent/pull/12654) (sign-in for
  host harness MCP servers).

## Must hold

- `GET /v1/mcp-registry/services` returns `status`, `status_detail` and `workspace_host` per service; `connected` is true only for `connected` and `not_needed`.
- No service reads Connected because it is configured: `auth: none` is `not_needed`, and a missing account is `sign_in_required`.
- A stored account with an unexpired token is `connected` from metadata alone; one whose token has expired is refreshed as a call would, within 15 seconds, and a refused refresh is `sign_in_required`, any other failure `error`. The MCP service is never contacted and no secret is returned.
- A `github`/`databricks` service on a server without that connection is `unavailable`; its picker switch stays off.
- A failed test that signing in can fix (no account, refused refresh, HTTP 401) carries `sign_in_required: true` with status 400 or 502, never 401. HTTP 403 and transport failures do not.
- **Sign in** goes to `/v1/connections/<provider>/connect` with `return_to` the current page; the Databricks form is filled in with the connected workspace.
- TODO(owner): on a real workspace, a Databricks account whose refresh token has lapsed reads Sign in needed, and signing in from the card returns to Connected (not checked: no workspace here).

## Key code

- `omnigent/server/mcp_registry.py`: `McpSignInRequired`, `McpAccountStatus`, `account_status`, `token`
- `omnigent/server/routes/mcp_registry.py`: `create_mcp_registry_router`, `_sign_in_required`
- `web/src/lib/mcpRegistrySignIn.ts`: `registryAccountStatus`, `registrySignInUrl`, `RegistryRequestError`
- `web/src/components/McpRegistry.tsx`: `ServiceConnection`, `McpRegistryPicker`
- `web/src/pages/settings/search/catalog/mcp.ts`: `MCP_SERVICES_ENTRY`

## Tests

- `tests/server/test_mcp_registry.py::test_account_status_comes_from_the_stored_account_not_the_configuration`
- `tests/server/test_mcp_registry.py::test_failed_connection_test_says_when_signing_in_fixes_it`
- `web/src/components/McpRegistry.test.tsx`

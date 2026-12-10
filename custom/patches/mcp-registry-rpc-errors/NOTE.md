# mcp-registry-rpc-errors

Needs: mcp-sign-in-status
Covers: 2c2630667e110be5

When a registry MCP service answers with a JSON-RPC error, **Test connection**
in Settings → MCP and an agent's tool call show the service's error code and
message instead of "MCP request failed. Ask the server operator to check
diagnostics." The message is put on one line, cut to 300 characters, and
the request's own credential, bearer tokens, JWTs, `access_token`-style values
and long opaque strings are replaced by `[redacted]`. A message that reads like an authorization failure
(`invalid_grant`, a failed token exchange, `unauthorized`, ...) adds what to
do for the service's `auth`: reconnect the account, authorize the connection
with the service, or ask the operator. The server log says `failure=rpc` and
the code.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** the test endpoint's errors in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections).
- **Upstream:** proposed from `fix/mcp-registry-rpc-errors`; no upstream
  issue or pull request yet. The upstream copy has its own provider-name map;
  this copy reuses `_PROVIDER_LABELS` from `mcp-sign-in-status`, which inserts
  at the same spot and is why this series needs it.

## Must hold

- A JSON-RPC error from `initialize`, `tools/list` or `tools/call` raises `McpUpstreamError` with `kind == "rpc"`, `rpc_code` set, and a message starting `MCP service returned an error (JSON-RPC <code>): <message>`.
- No credential-shaped value from the service's message reaches the detail; the warning log carries the code, never the message.
- Auth-shaped messages get the hint for the service's `auth`; other messages get none.

## Key code

- `omnigent/server/mcp_registry.py`: `_upstream_error`, `_rpc_error`, `_rpc_message`, `_auth_hint`, `McpUpstreamError`

## Tests

- `tests/server/test_mcp_registry.py::test_jsonrpc_error_names_the_service_message_and_an_auth_hint`
- `tests/server/test_mcp_registry.py::test_jsonrpc_error_message_is_trimmed_and_credential_values_are_removed`

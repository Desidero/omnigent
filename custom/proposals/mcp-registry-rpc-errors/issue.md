# [Bug] MCP registry: a service's JSON-RPC error is reported as a generic failure

When a registry MCP service answers with a JSON-RPC error, **Settings → MCP → Test connection** shows only "MCP request failed. Ask the server operator to check diagnostics." An agent's tool call gets the same text, and the server log has no more detail:

```
WARNING [omnigent.server.mcp_registry] Registry MCP request failed service=<id> tool=tools/list failure=unexpected http_status=None
```

Example: a service that exchanges the user's credential for a third-party token the user has not authorized yet answers `initialize` with HTTP 200 and

```json
{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"BAD_REQUEST: The OAuth token exchange failed with HTTP status code 400 Bad Request. ... (error -> invalid_grant)","data":null}}
```

That message tells the user what to fix (authorize the connection), but nobody sees it.

Cause: `ClientSession.initialize()` / `list_tools()` / `call_tool()` raise `mcp.shared.exceptions.McpError` for a JSON-RPC error. `_upstream_error` in `omnigent/server/mcp_registry.py` recognises only `httpx.HTTPStatusError`, timeouts and `httpx.RequestError`, so `McpError` falls through to `kind="unexpected"` and the generic text.

Expected: the test result and the tool-call error name the service's JSON-RPC code and message, cleaned of anything credential-shaped and truncated, with a hint when it is an authorization failure. The log names the code.

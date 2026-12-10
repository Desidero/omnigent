# [Bug] MCP registry "Test connection" waits the full timeout when a service answers a request with 202, and has no bound of its own

In Settings → MCP, **Test connection** on a registry service sometimes spins for the service's whole `timeout` (60 s by default, up to 300 s) and then fails with "MCP request timed out; completion is unknown."

One case we traced: the only reply to `initialize` was HTTP 202 with no body, after about a second. A retry a minute later got the normal sequence (`initialize` 200, `notifications/initialized` 202, `tools/list` 200) and passed in under a second.

Cause:

- Streamable HTTP answers a JSON-RPC request with JSON or an event stream; 202 is only for notifications and responses. The MCP Python client (`mcp/client/streamable_http.py`, `_handle_post_request`) returns silently on a 202 to any POST, including a request, and then waits for a response that never arrives. `asyncio.timeout(service.timeout)` in `McpRegistry.execute` is the only bound.
- More generally, `POST /v1/mcp-registry/services/{id}/test` has no bound shorter than the service's `timeout`. `token()` (a possible OAuth refresh) runs before that timeout starts, and the SDK's `terminate_on_close` `DELETE` can wait the client timeout again after discovery. `registryRequest` in `web/src/lib/mcpRegistry.ts` has no client timeout.

Expected: a service that accepts a request without answering fails at once with a message that says so. Any other stall ends an interactive test within a short, fixed bound, and the UI says the result is unknown.

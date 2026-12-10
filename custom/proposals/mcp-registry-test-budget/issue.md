# [Bug] MCP registry "Test connection" can outlast a reverse proxy's timeout and shows a false failure

In Settings → MCP, testing one registry service that is slow to answer leaves its card busy for up to the service's `timeout` (60 s by default, up to 300 s). The credential lookup and the session-close `DELETE` add to that. If a second service is tested meanwhile behind a reverse proxy with a 30–60 s request timeout, the second request can wait behind the first. The proxy then returns its own non-JSON 502/504, and the card shows "MCP registry request failed" even though the second service works.

Code path: `POST /v1/mcp-registry/services/{id}/test` → `McpRegistry.execute`. `token()` runs before `asyncio.timeout(service.timeout)`, and the SDK's `terminate_on_close` `DELETE` uses the client's per-request timeout. `registryRequest` in `web/src/lib/mcpRegistry.ts` has no client timeout and maps any non-JSON error to the generic message.

Expected: a connection test answers within a bound shorter than common proxy timeouts. When the answer never arrives, the UI says the result is unknown rather than reporting a failure.

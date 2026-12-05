# databricks-token-refresh

Needs: none
Covers: 5fa03f2cf58ad289

When the workspace rejects a user's stored Databricks refresh token, a
Databricks Sandbox launch now says to reconnect Databricks instead of
"Connect Databricks first", which read as if the user had never connected.
Concurrent requests for one user share one refresh, so a token endpoint that
rotates refresh tokens no longer sees parallel refreshes invalidate each
other, and requests queued behind a rejected refresh fail at once.

- **Turn on:** on by default.
- **Docs:** [DATABRICKS_CONNECT.md](../../designs/DATABRICKS_CONNECT.md) (the Refresh paragraph).
- **Upstream:** proposed from `fix/databricks-token-refresh` (not filed yet); fork issue [#71](https://github.com/Desidero/omnigent/issues/71).

## Must hold

- A refresh the token endpoint refuses (HTTP 400 or 401) makes the sandbox owner resolver raise `DatabricksReconnectRequired`, an `OwnerCredentialMissingError` whose message says to reconnect; it never says "Connect Databricks first".
- Other refresh failures, and every caller other than the sandbox owner path (the credential broker, model listings), still get `None`.
- Within one server process, concurrent resolutions for a user make at most one refresh call; the others re-read the stored connection afterwards. A rejected refresh token is not sent again for 60 seconds.
- The lock and the rejection memory are workspace-scoped caches.

## Key code

- `omnigent/server/databricks_identity.py`: `resolve_databricks_token`, `DatabricksReconnectRequired`, `_refresh_lock`
- `omnigent/server/databricks_app.py`: `DatabricksTokenRejected`
- `omnigent/server/databricks_app_client.py`: `_token_request`
- `omnigent/server/connections_registry.py`: `connection_providers`

## Tests

- `tests/server/test_databricks_sandbox_owner_identity.py::test_a_rejected_refresh_asks_the_owner_to_reconnect`
- `tests/server/test_databricks_sandbox_owner_identity.py::test_concurrent_requests_share_one_refresh`
- `tests/server/test_databricks_app.py::test_a_refused_refresh_is_told_apart_from_other_failures`

<!-- Draft upstream issue for the databricks-token-refresh series; title: Databricks connection: a rejected token refresh says "Connect Databricks first", and concurrent refreshes race -->
> Status: not filed.

## What happens

A user whose Databricks account connection has been working gets, on a Databricks Sandbox launch, "Connect Databricks first: this server runs Databricks Sandboxes as your own Databricks identity…". The server log shows several `Databricks token refresh failed for <user>: Databricks token endpoint returned 400` warnings within a few seconds just before it.

## Cause

`resolve_databricks_token` (`omnigent/server/databricks_identity.py`) logs a failed refresh and returns `None`, and the sandbox launcher reads `None` as "no connection". So a refresh token that expired or was revoked is reported as if the user had never connected. Concurrent requests for the same user also each refresh on their own; with a token endpoint that rotates refresh tokens, parallel refreshes can invalidate each other.

## Proposal

- Tell a refused refresh (HTTP 400/401 from the token endpoint) apart from other failures, and have the sandbox owner path report "reconnect Databricks".
- Refresh once per user at a time; requests that waited re-read the stored connection instead of refreshing again.

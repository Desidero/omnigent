# mcp-registry-databricks-profile

Needs: mcp-sign-in-status
Covers: 8cdde85f6f47cc69

A service in the MCP registry file can set `auth: databricks_profile` with
`profile: <name>`. The server then mints the upstream bearer from that
Databricks CLI profile on its own host, in process, caches it and renews it
before it expires. Nothing is pasted in Settings → MCP, and the service reads
No sign-in needed. Every user would act as the profile's identity, so a server
that is not the single-user local runtime refuses to start with such a service,
and only its local user can use the service; `allowed_users` does not lift this. Ambient `DATABRICKS_*` credential variables
take precedence over the profile.

- **Turn on:** add a service with `auth: databricks_profile` and `profile` to
  the `OMNIGENT_MCP_REGISTRY` file; needs the `databricks` extra.
- **Docs:** the `auth` and `profile` rows and the profile example under
  "Administrator configuration" in the
  [registry README](../../examples/mcp-registry/README.md#administrator-configuration);
  the `auth` values and `not_needed` in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections).
- **Upstream:** proposed from `fix/mcp-registry-databricks-profile`; upstream
  issue and pull request not opened yet.

## Must hold

- A `databricks_profile` service sends `Authorization: Bearer` minted from its `profile` through `DatabricksProfileTokenProvider`; one provider per profile, reused across calls (the SDK caches and renews the token), rebuilt after a failed mint; a mint that stalls fails within the service `timeout`, and concurrent callers share one in-flight mint per profile (one worker thread).
- `profile` is required for `databricks_profile` and rejected for every other `auth`.
- The catalog reports the service `not_needed` and `connected: true` without reading the credential store or minting; a pasted token is refused.
- Startup fails unless the server is single-user (header auth with `OMNIGENT_LOCAL_SINGLE_USER`), whatever `allowed_users` says; it also fails without the Databricks SDK.
- Only the reserved `local` user (no identity header) sees or calls the service (`McpService.permits`), whatever `allowed_users` says.
- `allowed_users` and the tool allowlist are checked before a token is minted.
- A failed mint returns a fixed message naming `databricks auth login --profile <name>`; SDK error text is neither returned nor logged.

## Key code

- `omnigent/server/mcp_registry.py`: `McpService`, `McpService.permits`, `_profile_token`, `account_status`, `_check_profile_services`

## Tests

- `tests/server/test_mcp_registry.py::test_profile_service_mints_from_the_server_profile_without_an_account`
- `tests/server/test_mcp_registry.py::test_profile_service_is_refused_on_a_shared_server`
- `tests/server/test_mcp_registry.py::test_invalid_operator_configuration_fails_early`

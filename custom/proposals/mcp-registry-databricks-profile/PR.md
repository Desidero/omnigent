Title: feat(mcp-registry): authenticate a service with the server's Databricks CLI profile

## Related issue

Closes #TODO

## Summary

A local server can now reach a Databricks MCP service (for example `/api/2.0/mcp/sql`) as the profile already signed in on the server host, with no token to paste. Before, there were two options. `auth: bearer` takes a pasted token that is never refreshed, and Databricks OAuth tokens expire in about an hour. `auth: databricks` needs a Databricks Connect OAuth app, which a laptop server usually doesn't have.

- `auth: databricks_profile` with `profile: <name>` mints the upstream bearer through the existing `DatabricksProfileTokenProvider`. It runs in process and keeps one provider per profile. The SDK caches the token and renews it before expiry, and each mint is bounded by the service `timeout`. `profile` is required for this auth and rejected for every other.
- The catalog reports the service as connected, because there is no per-user account. Settings shows only **Test connection**, and a pasted token is refused.
- Every user would act as the profile's identity, so the registry refuses to start with such a service unless the server is the single-user local runtime (header auth with `OMNIGENT_LOCAL_SINGLE_USER`, the same check as `warn_if_single_user_exposed`). Only the server's local user (a request with no identity header) can see or call the service. `allowed_users` keeps its usual meaning and does not lift this. Concurrent mints for a profile share one worker thread, so a hung `databricks auth token` cannot exhaust the default thread pool. The registry also refuses to start without the `databricks` extra. Ambient `DATABRICKS_*` credential variables take precedence over the profile, as in the Databricks SDK.
- A failed mint returns a fixed message naming `databricks auth login --profile <name>`. The SDK's error text is neither returned nor logged.
- Docs: `examples/mcp-registry/README.md` and `designs/MCP_REGISTRY_API.md`.

## Test Plan

- `tests/server/test_mcp_registry.py`:
  - `test_profile_service_mints_from_the_server_profile_without_an_account` covers the catalog state, the refused paste, the hidden SDK error, rebuilding after a failed mint, reuse of a healthy provider, and a stalled mint failing within the timeout.
  - `test_profile_service_is_refused_on_a_shared_server` covers single-user, header multi-user and accounts, each with `allowed_users` set.
  - New cases in `test_invalid_operator_configuration_fails_early`.
- Manual check on a throwaway loopback server with a registry entry for the Databricks SQL MCP service and `auth: databricks_profile`:
  - The catalog showed the service connected with no account stored, and **Test connection** listed its tools.
  - A native Claude session with the service attached called `execute_sql_read_only` for `SELECT 42 AS answer, current_date() AS today` and returned the row. No token was pasted.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [ ] Bug fix
- [x] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [x] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

Manual check: a loopback server ran the registry with one `databricks_profile` service. A native Claude session on it called the SQL tool, and the upstream accepted the minted token.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

A registry MCP service can authenticate with the server's own Databricks CLI profile (`auth: databricks_profile`), with no token to paste or refresh.

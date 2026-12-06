<!-- Draft PR body for the databricks-token-refresh series; title: fix(databricks): ask to reconnect after a rejected refresh; refresh once per user -->
> Status: not filed. Needs an upstream issue first (draft in `issue.md`).

## Related issue

Closes #TODO (issue to be opened)

## Summary

When the workspace refuses a user's stored Databricks refresh token, a Databricks Sandbox launch said "Connect Databricks first", although the user had connected and only needs to connect again. `resolve_databricks_token` returned `None` for any failed refresh, and the launcher reads `None` as "not connected". Concurrent requests for one user also refreshed independently.

- **Refused vs. failed.** The token client raises `DatabricksTokenRejected` (a `DatabricksAppError`) for HTTP 400 and 401.
- **Reconnect message.** The sandbox owner resolver (`raise_on_rejected_refresh=True`) raises `DatabricksReconnectRequired`, an `OwnerCredentialMissingError` that says to reconnect Databricks. Other callers, such as the credential broker, still get `None`.
- **Single-flight refresh.** One refresh per user at a time within a process; waiting requests re-read the stored connection. A refused refresh token is not sent again for a minute, so queued requests fail at once. The lock and the rejection memory are workspace-scoped caches.

## Test Plan

- `tests/server/test_databricks_sandbox_owner_identity.py`: four concurrent launches after a refused refresh make one refresh call and all get the reconnect message; a 503 still reads as not connected; four concurrent resolutions of an expiring token make one refresh call and all get the fresh token.
- `tests/server/test_databricks_app.py::test_a_refused_refresh_is_told_apart_from_other_failures`: 400 and 401 raise `DatabricksTokenRejected`, 503 does not.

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

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

A Databricks Sandbox launch after an expired or revoked Databricks connection now asks to reconnect Databricks instead of saying it was never connected

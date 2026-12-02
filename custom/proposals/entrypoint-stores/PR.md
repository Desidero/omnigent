## Related issue

Closes #<issue>

## Summary

The Docker and Databricks Apps entrypoints did not build the Inbox item store, the proactive agent's settings store or the shared-preference store that `omnigent server` passes to `create_app`. Those deployments had no Inbox (`inbox_items_available: false`), no proactive agent, and no shared-preference API even with `shared_preferences_authority_id` set.

- Move the CLI's construction of the three stores into one helper in `omnigent/cli.py` (`_build_inbox_and_preference_stores`, next to the `_build_routing_backends` helper the entrypoints already share since #11105), with the authority-id validation split out as `_parse_shared_preferences_authority_id`.
- Call it from `omnigent server`, `deploy/docker/entrypoint.py::build_app` and `deploy/databricks/src/app.py`. An invalid authority id stops startup everywhere; `omnigent server` keeps its message and exit code.
- `docs/shared-preferences-api.md` now says which entrypoints mount the API.

## Test Plan

```sh
.venv/bin/python -m pytest \
  tests/deploy/test_docker_entrypoint_import.py \
  tests/deploy/test_databricks_app_sandbox_config.py \
  tests/deploy/test_databricks_app_lakebase_cold_start.py \
  "tests/cli/test_cli.py::test_server_rejects_invalid_preference_authority" \
  --reruns 0 -q
```

42 passed. The new cases fail without the fix:

- `test_build_app_wires_inbox_and_preference_stores` (Docker, with and without an authority id): builds the app on a migrated SQLite database through the existing fixture, checks the stores reaching `create_app`, the preference store's authority, and that `/v1/inbox/items` and `/v1/preferences/shared` are mounted only as expected. The policy-modules test now shares its `create_app` recorder as a fixture.
- `test_build_app_rejects_invalid_preference_authority` (Docker).
- `test_inbox_and_preference_stores_reach_create_app` (Databricks boot, with and without an authority id): each store is constructed once on the app's database URI and handed to `create_app`. The cold-start harness stubs the three new store classes like the others.
- The CLI's existing invalid-authority test still passes unchanged.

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
- [x] Integration tests added / updated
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

Docker and Databricks Apps deployments get the Inbox, the proactive agent and the shared-preference API, as `omnigent server` does

🤖 Generated with [Claude Code](https://claude.com/claude-code)

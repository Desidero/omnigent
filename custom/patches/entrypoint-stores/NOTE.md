# entrypoint-stores

Needs: none
Covers: 0ed5a6f1ee87750f

The Docker image and the Databricks Apps entrypoint build the Inbox, proactive
agent and shared-preference stores the way `omnigent server` does. Without
them those deployments report `inbox_items_available: false`, agents cannot
post to the Inbox, the proactive agent stays off, and the shared-preference API
(and anything stored through it, such as saved chat link rules) is never
mounted, even with `shared_preferences_authority_id` set.

- **Turn on:** on by default; the shared-preference store needs
  `shared_preferences_authority_id` in the server config, as with
  `omnigent server`.
- **Docs:** [shared-preferences-api.md](../shared-preferences-api.md) (which entrypoints mount the API).
- **Upstream:** proposed from `fix/databricks-docker-entrypoint-stores` (pull request not opened yet).

## Must hold

- `omnigent server`, the Docker entrypoint and the Databricks Apps entrypoint pass `create_app` the same Inbox item store, proactive-agent settings store and, when `shared_preferences_authority_id` is set, shared-preference store.
- Without `shared_preferences_authority_id` no preference store is built and `/v1/preferences/shared` is not mounted.
- An invalid `shared_preferences_authority_id` stops startup on every entrypoint; `omnigent server` keeps its error message.

## Key code

- `omnigent/cli.py`: `_InboxAndPreferenceStores`, `_parse_shared_preferences_authority_id`, `_build_inbox_and_preference_stores`
- `deploy/docker/entrypoint.py`: `build_app`
- `deploy/databricks/src/app.py`

## Tests

- `tests/deploy/test_docker_entrypoint_import.py::test_build_app_wires_inbox_and_preference_stores`
- `tests/deploy/test_docker_entrypoint_import.py::test_build_app_rejects_invalid_preference_authority`
- `tests/deploy/test_databricks_app_sandbox_config.py::test_inbox_and_preference_stores_reach_create_app`
- `tests/cli/test_cli.py::test_server_rejects_invalid_preference_authority`

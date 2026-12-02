### Description

The Docker image and the Databricks Apps entrypoint build the app without the Inbox item store, the proactive agent's settings store or the shared-preference store, which `omnigent server` passes to `create_app`. On those deployments:

- `/v1/info` reports `inbox_items_available: false`, and agents cannot post to the Inbox;
- the proactive agent stays off;
- the shared-preference API (`/v1/preferences/...`) is never mounted, even when the server config sets `shared_preferences_authority_id`.

Expected: the same config gives the same features under all three entrypoints, as #11105 set out to do for the other `create_app` settings.

### Steps to reproduce

1. Deploy with the Docker image (`deploy/docker/entrypoint.py`) or as a Databricks App (`deploy/databricks/src/app.py`), with `shared_preferences_authority_id: <id>` in the server config.
2. `GET /v1/info`: `inbox_items_available` is `false`.
3. `GET /v1/preferences/shared`: 404.
4. The same config under `omnigent server -c <config>` reports `inbox_items_available: true` and serves the preferences API.

Code path: `omnigent/cli.py` builds `SqlAlchemyInboxItemStore`, `ProactiveAgentSettingsStore` and (with an authority id) `SqlAlchemyPreferenceStore` and passes them to `create_app`. `deploy/docker/entrypoint.py::build_app` and `deploy/databricks/src/app.py` build neither, and `create_app` leaves those features off when the stores are `None`.

### Version

main at aa813da75f

### OS

Linux

### Harness

Not applicable

### Harness mode

Not applicable

### Platform or device

Docker, Other (Databricks Apps)

### Observed impact

Some users or sessions

### Authentication type

Not authentication-related

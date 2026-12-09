# docker-entrypoint-spaces

Needs: none
Covers: f3f2039f725f46d4

Spaces can turn on in the Docker image and on Databricks Apps. Both
entrypoints called `create_app` without a space store, so `/v1/info` reported
`spaces: false` even with `spaces` in `OMNIGENT_FEATURES`. The Docker
entrypoint now builds the same store as `omnigent server`, in `spaces/`
under the artifact directory (on the same persistent volume) or at the
config's `space_location`; a Databricks App builds one
only when its config sets `space_location`, since its local disk is lost on
restart or redeploy.

- **Turn on:** `spaces` in `OMNIGENT_FEATURES`; on Databricks Apps also
  `space_location` in the server config.
- **Docs:** [Docker: Spaces](../../deploy/docker/README.md#spaces),
  [Databricks Apps: Storage](../../deploy/databricks/README.md#storage), the
  `spaces` row of [Feature flags](../../designs/FEATURE_FLAGS.md).
- **Upstream:** proposed from `fix/docker-entrypoint-spaces` (issue and pull
  request not opened yet).

## Must hold

- The Docker entrypoint always passes a space store to `create_app`: the config's `space_location` (relative to the config file), else `<artifact dir>/spaces` (a relative artifact dir resolved against the working directory); with `spaces` on, `/v1/info` reports `spaces: true`.
- With `spaces` off, building the store creates nothing on disk.
- The Databricks App passes no space store unless its config sets `space_location`, and logs where spaces are kept when it does.
- `omnigent server` keeps its store as before: `<data_dir>/spaces` or `space_location`, cleanup only while `spaces` is on.

## Key code

- `omnigent/cli.py`: `_space_location`, `_create_space_store`
- `deploy/docker/entrypoint.py`: `build_app`
- `deploy/databricks/src/app.py`: `space_store`

## Tests

- `tests/deploy/test_docker_entrypoint_import.py::test_build_app_passes_a_space_store`
- `tests/deploy/test_docker_entrypoint_import.py::test_space_default_follows_a_relative_artifact_dir`
- `tests/deploy/test_databricks_app_sandbox_config.py::test_space_store_only_with_a_configured_location`

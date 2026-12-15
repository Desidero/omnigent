# docker-entrypoint-spaces

Needs: none
Covers: 4071fda1fe2b4b81

Spaces can turn on in the Docker image. Its entrypoint called `create_app`
without a space store, so `/v1/info` reported `spaces: false` even with
`spaces` in `OMNIGENT_FEATURES`. It now builds the same store as `omnigent
server`, in `spaces/` under the artifact directory (on the same persistent
volume) or at the config's `space_location`. A Databricks App keeps spaces in
its UC volume upstream and is not changed here.

- **Turn on:** `spaces` in `OMNIGENT_FEATURES`.
- **Docs:** [Docker: Spaces](../../deploy/docker/README.md#spaces), the
  `spaces` row of [Feature flags](../../designs/FEATURE_FLAGS.md).
- **Upstream:** proposed from `fix/docker-entrypoint-spaces` (issue and pull
  request not opened yet).

## Must hold

- The Docker entrypoint always passes a space store to `create_app`: the config's `space_location` (relative to the config file), else `<artifact dir>/spaces` (a relative artifact dir resolved against the working directory); with `spaces` on, `/v1/info` reports `spaces: true`.
- With `spaces` off, building the store creates nothing on disk.
- `omnigent server` keeps its store as before: `<data_dir>/spaces` or `space_location`, cleanup only while `spaces` is on.

## Key code

- `omnigent/cli.py`: `_space_location`, `_create_space_store`
- `deploy/docker/entrypoint.py`: `build_app`

## Tests

- `tests/deploy/test_docker_entrypoint_import.py::test_build_app_passes_a_space_store`
- `tests/deploy/test_docker_entrypoint_import.py::test_space_default_follows_a_relative_artifact_dir`

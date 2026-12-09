<!-- Draft PR body for the docker-entrypoint-spaces series; title: fix(deploy): give the Docker and Databricks entrypoints a space store -->
> Status: not filed. Branch `fix/docker-entrypoint-spaces` is pushed; a bug fix needs an upstream issue first.

## Related issue

Closes #TODO (issue to be opened)

## Summary

Spaces turn on only when the server has both the `spaces` feature and a space store (`app.state.spaces_available` in `omnigent/server/app.py`). `omnigent server` builds a `LocalSpaceStore` and passes it to `create_app`, but the Docker entrypoint (`deploy/docker/entrypoint.py`) and the Databricks Apps entrypoint (`deploy/databricks/src/app.py`) never did, so with `OMNIGENT_FEATURES=spaces` both report `"spaces": false` in `/v1/info` and the Spaces UI, routes and tools stay off. Spaces arrived (as gadgets) after the entrypoints were last brought in line with `omnigent server`, and were never wired there.

- The CLI's store construction moves into `_create_space_store(cfg, config_path, default)`, and `_space_location` takes an optional default. `omnigent server` behaves as before.
- The Docker entrypoint builds the same store: the config's `space_location` (relative to the config file), else `spaces/` in the artifact directory (`/data/artifacts/spaces` by default; a relative artifact directory is resolved against the working directory first, as the artifact store uses it). The artifact directory is the one path every bundled deployment keeps on a persistent volume (compose mounts `/data`; the Fly and Kubernetes manifests mount `/data/artifacts`). With the flag off the store touches nothing on disk, as on the CLI.
- The Databricks App builds a store only when its config sets `space_location`, and logs where. The bundled store is a local directory, and an app's local disk does not survive a restart or redeploy, so spaces stay opt-in there; durable spaces on an app need a `SpaceStore` on persistent storage.
- Docs: `deploy/docker/README.md` (Spaces), `deploy/docker/config.yaml.example`, `deploy/databricks/README.md` (Storage), `deploy/README.md` (the `--space-dir` example) and the `spaces` row of `designs/FEATURE_FLAGS.md`.

## Test Plan

- `tests/deploy/test_docker_entrypoint_import.py::test_build_app_passes_a_space_store` builds the Docker app on a migrated SQLite database and checks the store `create_app` receives: a relative `space_location` resolves against the config file and, with `spaces` on, the directory exists and `spaces_available()` is true; unset, the store sits in `<artifact dir>/spaces`, nothing is created and spaces stay off. `test_space_default_follows_a_relative_artifact_dir` checks that a relative `ARTIFACT_DIR` puts spaces under the working directory's artifact dir, not beside the config file.
- `tests/deploy/test_databricks_app_sandbox_config.py::test_space_store_only_with_a_configured_location` boots the Databricks entrypoint and checks that `create_app` gets a store at the configured location, and `None` without one.
- Both fail on `main` (`KeyError: 'space_store'`).
- `pytest tests/deploy/test_docker_entrypoint_import.py tests/deploy/test_databricks_app_sandbox_config.py tests/deploy/test_docker_entrypoint_capabilities.py`: 34 passed; `pytest tests/deploy/ tests/server/test_identity_migration.py`: all passed.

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

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

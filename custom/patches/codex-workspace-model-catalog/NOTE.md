# codex-workspace-model-catalog

Needs: none
Covers: bd9cb0df212bbc22

A native Codex session on a Databricks profile offers, in its in-session model
picker, the models its workspace serves. Codex took its model list from the
gateway's `/models`, which can list only some of them (in one workspace, only
Kimi, GLM and DeepSeek), while Omnigent checks a launch pick against the
workspace's own listing. A session could therefore launch on a GPT model that
its picker then left out, and switching back to GPT mid-session was not
possible. The profile launch now adds each served model the gateway's list
lacks to the session's Codex catalog, with Codex's own metadata for it.
The two `codex debug models` probes this takes are cached on disk for 10
minutes, so repeat launches skip about a second each.

- **Turn on:** on by default for `codex-native` on the Databricks profile route.
- **Docs:** `model-and-effort` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/codex-workspace-model-catalog`; upstream issue
  and pull request not opened yet.

## Must hold

- On a Databricks profile launch, every served model that Codex's bundled catalog has an entry for appears in the session's `model/list`, under the served id, visible, with that entry's metadata.
- Models the gateway's `/models` already lists keep their gateway entries; a served model with no bundled entry is left out.
- A failed `codex debug models` probe or catalog write leaves Codex on its own catalog, and the launch goes ahead; a probe that only served this extension logs one debug line.
- Launches without a Databricks profile write the same launch catalog as before (only the alias for a Unity Catalog pin).
- The probes run on the Codex binary, not a configured app-server launcher, and a launch with a configured launcher writes no launch catalog at all (upstream keeps the launcher's own catalog authoritative), so served models are added only without one.
- The workspace listing is read once per launch, for both the model pick and the catalog.
- A profile launch's two `codex debug models` probes are cached in `~/.omnigent/cache/codex-launch-catalog/` for 10 minutes, keyed by profile, workspace host, Codex version and binary, launch overrides and the gateway URL; another key or an expired entry probes again.
- A failed probe is never cached as a success (it is kept 60 seconds as a failure), concurrent launches with one key share one probe, and the cache holds only catalog rows, never a credential.
- The cache never stops a launch: an error while keying or locking probes uncached, and a launch that reuses another's recent failure logs a debug line. Entries and their locks untouched for a day are pruned.

## Key code

- `omnigent/inner/codex_executor.py`: `model_catalog_with_served_models`, `write_launch_model_catalog`, `_cached_launch_probe`, `_launch_probe_cache_key`
- `omnigent/harnesses/codex_native/app_server.py`: `_databricks_launch_materialization`, `_resolve_databricks_codex_model`, `build_codex_native_server`, `CodexNativeAppServer`, `_prepare_launch_model_catalog`

## Tests

- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_start_lists_served_models_the_gateway_catalog_omits`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_build_codex_native_server_pins_profile_resolved_model`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_start_launches_a_unity_catalog_pin_with_its_launch_catalog`
- `tests/inner/test_codex_model_catalog.py::test_a_failed_served_model_probe_keeps_codex_on_its_own_catalog`
- `tests/inner/test_codex_model_catalog.py::test_a_second_profile_launch_reuses_the_cached_probes`
- `tests/inner/test_codex_model_catalog.py::test_a_launch_with_another_key_probes_again`
- `tests/inner/test_codex_model_catalog.py::test_an_expired_launch_probe_runs_again`
- `tests/inner/test_codex_model_catalog.py::test_a_failed_launch_probe_is_not_cached_as_a_success`
- `tests/inner/test_codex_model_catalog.py::test_concurrent_profile_launches_share_one_probe`
- `tests/inner/test_codex_model_catalog.py::test_a_cache_that_cannot_key_the_launch_still_probes`
- `tests/inner/test_codex_model_catalog.py::test_a_config_date_does_not_stop_the_launch`
- `tests/inner/test_codex_model_catalog.py::test_long_unused_entries_take_their_locks_with_them`

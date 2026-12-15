# codex-workspace-model-catalog

Needs: none
Covers: 6400ddf1854eb3cf

A native Codex session on a Databricks profile offers, in its in-session model
picker, the models its workspace serves. Codex took its model list from the
gateway's `/models`, which can list only some of them (in one workspace, only
Kimi, GLM and DeepSeek), while Omnigent checks a launch pick against the
workspace's own listing. A session could therefore launch on a GPT model that
its picker then left out, and switching back to GPT mid-session was not
possible. The profile launch now adds each served model the gateway's list
lacks to the session's Codex catalog, with Codex's own metadata for it.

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
- The workspace listing is read once per launch, for both the model pick and the catalog.

## Key code

- `omnigent/inner/codex_executor.py`: `model_catalog_with_served_models`, `write_launch_model_catalog`
- `omnigent/harnesses/codex_native/app_server.py`: `_databricks_launch_materialization`, `_resolve_databricks_codex_model`, `build_codex_native_server`, `CodexNativeAppServer`

## Tests

- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_start_lists_served_models_the_gateway_catalog_omits`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_build_codex_native_server_pins_profile_resolved_model`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_start_launches_a_unity_catalog_pin_with_its_launch_catalog`
- `tests/inner/test_codex_model_catalog.py::test_a_failed_served_model_probe_keeps_codex_on_its_own_catalog`

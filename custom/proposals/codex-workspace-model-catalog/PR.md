Title: fix(codex-native): list the workspace's served models in the session picker

## Related issue

Closes #TODO

## Summary

On the Databricks profile route, native Codex's provider is the workspace gateway, and Codex builds its model catalog from that gateway's `/models`. That list can omit models the workspace serves: in one workspace it had only Kimi, GLM and DeepSeek, while the workspace's model-services listing has 19 GPT ids as well. Omnigent checks a launch pick against the workspace listing, so a session could launch on GPT and then not offer GPT in its picker. A mid-session switch back to GPT was not possible.

- `_databricks_launch_materialization` keeps the workspace listing it already reads (`served_models`) and passes it to `_resolve_databricks_codex_model`, so the listing is still read once per launch.
- `build_codex_native_server` hands it to `CodexNativeAppServer`. At start, `write_launch_model_catalog` adds each served model the provider catalog lacks to the session's `model_catalog_json` (`model_catalog_with_served_models`). Each entry is cloned from Codex's bundled entry for the same model, re-slugged to the served id and made visible, the way `extended_model_catalog` adds GLM. The metadata comes from `codex debug models --bundled`, so it does not depend on the provider the user's own Codex config selects. A served model with no bundled entry is left out.
- Codex's `model/list`, the session picker, the route-turn hook and mid-session switches then see those models, with Codex's own metadata.
- A failed probe or write keeps Codex on its own catalog, as before, with one debug log line when the probe served only this extension. Launches without a Databricks profile are unchanged.
- Both `codex debug models` probes are cached in `~/.omnigent/cache/codex-launch-catalog/` for 10 minutes, keyed by profile, workspace host, Codex version and binary, launch overrides and gateway URL, so repeat launches skip about a second each. A failure is kept 60 seconds; concurrent launches share one probe; only catalog rows are stored.
- Docs: `model-and-effort` in `feature-map/native-harnesses.md`.

## Test Plan

- `test_start_lists_served_models_the_gateway_catalog_omits` (`tests/harnesses/codex_native/app_server/test_launch_config.py`): served GPT models are added from their bundled entries; an already-listed model and one with no bundled entry are not. `test_a_failed_served_model_probe_keeps_codex_on_its_own_catalog` (`tests/inner/test_codex_model_catalog.py`): either probe failing writes no catalog and logs one debug line. Both fail without the fix. `test_build_codex_native_server_pins_profile_resolved_model` now also checks that the listing reaches the server. The cache tests in `tests/inner/test_codex_model_catalog.py` cover a repeat launch, another key, expiry, a failed probe and concurrent launches.
- Ran `tests/harnesses/codex_native/app_server/` and `tests/inner/test_codex_model_catalog.py`.
- Manual: with codex-cli 0.177.4 against a real workspace gateway, the session-shaped app-server's `model/list` returned the gateway's 8 models plus 12 GPT models, instead of the 8. Seven served GPT ids have no bundled entry and stay out: `system.ai.gpt-5-5-pro`, `gpt-5-4`, `gpt-5-4-mini`, `gpt-5-4-nano`, `gpt-5-3-codex`, `gpt-5-2` and `gpt-5-1`.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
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

N/A

## Release notes

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Native Codex on a Databricks profile offers the workspace's served models in the session's model picker, not only the models the gateway's `/models` lists.

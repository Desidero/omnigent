Title: fix(antigravity-native): launch agy in gateway mode on Databricks so Auto mode works

## Related issue

Closes #TODO

## Summary

agy offers Auto mode only to some connection types, and its Gemini API-key mode is not one of them. Databricks-backed native agy used that mode against Omnigent's local adapter, so every tool call needed approval. This launches agy in its enterprise gateway mode against the same adapter instead.

- **Adapter** (`gateway.py`): accepts its per-session key as `Authorization: Bearer` (what gateway mode sends) as well as `x-goog-api-key`. Routing, token refresh and model-name translation are unchanged.
- **Launch environment**: the supervisor sets `AGY_LLM_GATEWAY_URL` and `AGY_LLM_GATEWAY_API_KEY` instead of `GEMINI_API_KEY` / `GOOGLE_GEMINI_BASE_URL`, and keeps ambient Gemini key and `AGY_LLM_GATEWAY_*` values away from the child.
- **Model list**: `AGY_LLM_GATEWAY_MODELS` lists the discovered Gemini model services in agy's spelling (`system.ai.gemini-3-8-flash` → `gemini-3.8-flash`), newest first. Each listed name routes back to exactly one served model through the existing translation; ambiguous spellings are left out. The variable is agy's documented setting, so the adapter needs no new `GET /v1/models` route or response format.
- **Tiers**: `AGY_LLM_GATEWAY_TIER_PRO` / `_FLASH` / `_FLASH_LITE` name the newest served model of that kind, else the nearest kind, else the newest model. agy runs background work on these, including Auto mode's reviewer, which otherwise picks a model agy does not recognise and fails on Gemini 4.
- **Settings**: the launch no longer carries a placeholder `GEMINI_API_KEY`, and settings seeding never selects `modelProvider: "gemini"` for a Databricks launch, which gateway mode rejects; a value left by an earlier launch is removed on resume.

Gemini key, external gateway, legacy-key, ambient-key and OAuth launches are unchanged. The permission-mode mapping is unchanged: `default` passes no `--mode`, and agy starts in Auto where it is available.

```
agy ──(gateway mode, Bearer session key, agy model names)──▶ local adapter
    ──(profile token, system.ai.* model service)──▶ https://<workspace>/ai-gateway/gemini/v1beta/...
```

## Test Plan

- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py`
  - `test_gateway_environment_lists_served_models_and_tiers`: model list and tier choice for a full catalog, missing kinds, a single model and ambiguous spellings; every listed name routes back to its served model.
  - `test_supervisor_closes_gateway_when_real_child_exits`: a real child gets the gateway variables and no ambient `GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL`, `AGY_LLM_GATEWAY_*` or Databricks variables, and authenticates with Bearer.
  - `test_proxy_preserves_tool_payload_stream_and_refreshes_token`: x-goog and Bearer keys both pass; a wrong Bearer or another scheme is refused; the session key is never forwarded.
- `tests/harnesses/antigravity_native/test_antigravity_native_credentials.py::test_databricks_profile_launches_gateway_mode_without_gemini_provider`: a Databricks launch carries only the profile marker and never seeds (and removes a stale) `modelProvider: "gemini"`, even with an ambient key.
- Ran `tests/harnesses/antigravity_native/` and `tests/runner/test_antigravity_credential_errors.py` (788 passed), and the feature-map checks.
- The investigation and a manual verification of gateway mode against a Databricks workspace, with a shim in front of the adapter (agy 1.5.29), are in https://github.com/Desidero/omnigent/issues/128. This branch was not run against a live workspace.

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

The existing `tests/e2e_ui/shells/test_antigravity_gateway_setup.py` Databricks journey runs real agy through the adapter and now exercises gateway mode; it was not run locally.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Native agy on a Databricks profile offers Auto mode, so safe commands run without asking for approval.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

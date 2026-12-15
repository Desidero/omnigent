Title: fix(antigravity-native): start agy on a tool-capable model and match model names

## Related issue

Closes #TODO

## Summary

Stacks on the Databricks gateway-mode change (`fix/agy-databricks-gateway-mode`). In gateway mode agy starts on the first name in `AGY_LLM_GATEWAY_MODELS` when a session names no model, and it handles an unknown `--model` by falling back to that default without an error. Two problems followed:

- The discovered list put `gemini-nano-banana-2.1`, an image model without function calling, ahead of `gemini-4-neon` (names without a leading version sort first). Every unpinned agy session ran its agent turns on the image model.
- A session model such as `neon` reached `--model` unchanged. agy rejected the name ("not recognized as a known model") and ran the default instead, so the session silently used the image model too.

Changes:

- **Discovery** (`_is_gemini_service`): a Gemini service whose listing reports `capabilities.function_calling: false` is left out. A listing without `capabilities` is kept, as with `supported_api_types`.
- **Model matching** (`agy_model_choice`, `with_served_model`): before agy starts, the gateway spells the session's `--model` as a served agy name: the exact name, its served spelling (`system.ai.gemini-4-neon`), else the newest model of a named kind (`pro`, `flash`, `flash-lite`, using the existing tier kinds so `flash` never picks Flash-Lite), else the newest name containing that word (`neon` → `gemini-4-neon`). `gemini` or a number alone matches nothing. A model that matches nothing fails the gateway start with a message listing the served names.
- Docs: the Databricks section of `docs/native-agy-gateways.md`.

Non-Databricks agy launches don't go through the gateway and are unchanged.

## Test Plan

- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py`: `test_agy_model_choice_matches_a_served_name` (exact, served spelling, padded case, kinds with Flash and Flash-Lite at the same version, a word), `test_agy_model_choice_refuses_an_unserved_model` (unknown, `gemini`, numbers), `test_launch_model_is_spelled_as_served` (`--model X`, `--model=X`, no model).
- `tests/test_databricks_model_discovery.py::test_discover_gemini_models_uses_supported_api_types_with_prefix_fallback`: a service with `function_calling: false` is dropped, one with `true` kept.
- Ran `tests/harnesses/antigravity_native/`, `tests/test_databricks_model_discovery.py` and `tests/runner/test_antigravity_credential_errors.py`.
- Against a workspace listing with three image models: the list now starts with `gemini-4-neon`, and `neon`, `flash`, `pro` resolve to `gemini-4-neon`, `gemini-3.8-flash`, `gemini-3.1-pro`.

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

- [x] Yes
- [ ] No

## Changelog

Databricks-backed native agy sessions start on a tool-capable model and run the model you name (for example `neon`) instead of silently switching to an image model.

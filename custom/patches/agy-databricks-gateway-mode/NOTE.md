# agy-databricks-gateway-mode

Needs: none
Covers: 3c88a606536691d8

Native agy (`omni agy`, antigravity-native) with a Databricks profile as the
Gemini default offers Auto mode, so safe commands run without asking. agy used
to reach the local Databricks adapter in its Gemini API-key mode, which has no
Auto mode: every tool call, even `echo`, needed approval. It now runs in agy's
enterprise gateway mode only: on top of upstream's gateway variables
([upstream #17810](https://github.com/omnigent-ai/omnigent/pull/17810)), the
launch lists the served models newest first, sets `AGY_LLM_GATEWAY_TIER_PRO` /
`_FLASH` / `_FLASH_LITE` (served models, so Auto mode's reviewer runs on a
model agy knows), passes no Gemini API key, and the session's `settings.json`
no longer selects `modelProvider: "gemini"`. Other agy setups are unchanged.

- **Turn on:** on by default for a `kind: databricks`, `native_gemini: true`
  provider that is the Gemini default; start a new session.
- **Docs:** "Databricks" in
  [Native agy credentials and gateways](../native-agy-gateways.md#databricks).
- **Upstream:** proposed from `fix/agy-databricks-gateway-mode`; upstream issue
  and pull request not opened yet.

## Must hold

- A Databricks-backed agy child gets `AGY_LLM_GATEWAY_URL` (the local adapter) and `AGY_LLM_GATEWAY_API_KEY` (its session key), and no `GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL`, ambient `AGY_LLM_GATEWAY_*` or `DATABRICKS_*` variables.
- The adapter accepts the session key as `x-goog-api-key` or `Authorization: Bearer`, and nothing else; it never forwards that key upstream.
- `AGY_LLM_GATEWAY_MODELS` lists each served Gemini model once, in agy's spelling, newest first; every listed name routes back to exactly one served model, and image models and ambiguous spellings are left out. Names agy knows only with a `-preview` suffix carry it.
- Each tier names the newest served model of its kind, else the nearest kind, else the newest model.
- A Databricks launch never writes `modelProvider: "gemini"`, even with an ambient `GEMINI_API_KEY`, and removes one left by an earlier launch.
- Gemini key, external gateway, legacy-key, ambient-key and OAuth launches get the same environment and settings as before.
- Token refresh and model-name translation in the adapter are unchanged.
- TODO(owner): on a Databricks workspace, a new session runs a command in Auto mode without asking, and a command that leaves the sandbox is approved by the reviewer on the Flash tier (not checked: no workspace here).

## Key code

- `omnigent/harnesses/antigravity_native/gateway.py`: `gateway_environment`, `agy_model_names`, `agy_model_name`, `_presented_keys`, `run`
- `omnigent/harnesses/antigravity_native/credentials.py`: `DATABRICKS_PROFILE_ENV`, `AntigravityCredentials`
- `omnigent/harnesses/antigravity_native/bridge.py`: `ensure_agy_feedback_survey_disabled`

## Tests

- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_gateway_environment_lists_served_models_and_tiers`
- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_supervisor_closes_gateway_when_real_child_exits`
- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_proxy_preserves_tool_payload_stream_and_refreshes_token`
- `tests/harnesses/antigravity_native/test_antigravity_native_credentials.py::test_databricks_profile_launches_gateway_mode_without_gemini_provider`

# agy-gateway-model-pick

Needs: agy-databricks-gateway-mode
Covers: ee075fb8f56b0c49

Native agy on a Databricks profile starts on a model that can run an agent turn,
and runs the model a session asks for. agy takes the first name in
`AGY_LLM_GATEWAY_MODELS` when a session names no model, and that list put the
image model `gemini-nano-banana-2.1` first, so unpinned sessions ran on it. A
session model such as `neon` reached agy's `--model` unchanged; agy rejected the
name and fell back to the same default without saying so. Gemini services whose
listing reports `function_calling: false` are now left out, and the session's
model is matched to a served name before agy starts: the exact name, its served
spelling, the newest model of a kind (`pro`, `flash`, `flash-lite`), or the
newest name with that word (`neon`). A model that matches nothing, or only
`gemini` or a number, fails the launch and lists the served names.

- **Turn on:** on by default for Databricks-backed agy; start a new session.
- **Docs:** "Databricks" in
  [Native agy credentials and gateways](../native-agy-gateways.md#databricks).
- **Upstream:** proposed from `fix/agy-gateway-model-pick` on top of
  `fix/agy-databricks-gateway-mode`; upstream issue and pull request not opened yet.

## Must hold

- A Gemini service whose listing has `capabilities.function_calling: false` is neither listed for agy nor routed; one without `capabilities` is kept.
- A `--model` that is a served agy name, or a served id spelling of one, launches that model.
- A kind launches the newest model of that kind, never another kind of the same version; any other single word launches the newest name containing it. `gemini` and numbers alone match nothing.
- A `--model` that matches nothing fails the gateway start with a message listing the served names; agy is not started.
- A launch without `--model` is unchanged, and so is every non-Databricks agy launch.

## Key code

- `omnigent/harnesses/antigravity_native/gateway.py`: `agy_model_choice`, `with_served_model`, `run`
- `omnigent/models/databricks_model_discovery.py`: `_is_gemini_service`

## Tests

- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_agy_model_choice_matches_a_served_name`
- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_agy_model_choice_refuses_an_unserved_model`
- `tests/harnesses/antigravity_native/test_antigravity_native_gateway.py::test_launch_model_is_spelled_as_served`
- `tests/test_databricks_model_discovery.py::test_discover_gemini_models_uses_supported_api_types_with_prefix_fallback`

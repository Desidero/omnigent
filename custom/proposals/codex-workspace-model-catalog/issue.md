Title: Native Codex on a Databricks profile: the in-session model picker omits models the workspace serves

## Summary

On the Databricks profile route (a `kind: databricks` provider), a native Codex session's in-session model picker lists only what the gateway's codex `/models` endpoint returns. In one workspace that endpoint lists 8 models (Kimi, GLM and DeepSeek), while the workspace's model-services listing has 25 codex-servable ids, 19 of them GPT. Omnigent checks a launch pick against the workspace listing, so a session started with a GPT pick (for example `gpt-6.3-astra`) launches on GPT, but its picker never offers GPT. Once the session switches to another model, it cannot be switched back.

## Cause

- The picker is Codex's own list. `_codex_native_model_options` (`omnigent/runner/native_controls.py`) sends `model/list` to the session's app-server, and the route-turn hook does the same.
- On the profile route, Codex's provider is the workspace gateway (`_databricks_codex_config_overrides`), and Codex builds its catalog from that provider's `/models`. With the same overrides, `codex debug models` returns exactly the gateway's 8 rows.
- The launch check reads the workspace listing instead (`codex_launch_models` -> `databricks_profile_codex_models` in `omnigent/harnesses/codex_native/app_server.py`).
- The only launch catalog Omnigent writes (`write_launch_model_catalog`) adds a hidden alias for a Unity Catalog pin. On the profile route the pin is Codex's spelling (`gpt-6.3-astra`), so the alias is not written either. A GPT session there also runs on Codex's fallback model metadata.

## Reproduction

1. Configure a provider `kind: databricks` with a profile whose workspace gateway's `/models` lists fewer models than the workspace serves.
2. Start a native Codex session with a model pick the gateway's list omits, e.g. `gpt-6.3-astra`. It launches on that model.
3. Open the session's model picker. Only the gateway's models are listed.

## Expected

The in-session picker offers the models the session's launch accepts: the workspace's served models, with Codex's metadata where Codex knows the model.

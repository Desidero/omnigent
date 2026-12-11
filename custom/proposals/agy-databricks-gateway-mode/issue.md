Title: antigravity-native: Databricks-backed agy has no Auto mode, so every tool call needs approval

### Description

With a `kind: databricks`, `native_gemini: true` provider selected as the Gemini default, native agy sessions launch agy in its Gemini API-key mode: `omnigent/harnesses/antigravity_native/gateway.py` starts the local Databricks adapter and passes `GEMINI_API_KEY` and `GOOGLE_GEMINI_BASE_URL` to agy, and the bridge seeds `modelProvider: "gemini"` into the session's `settings.json`.

agy does not offer Auto mode to API-key connections, so every tool call, including `echo`, needs manual approval:

```
$ agy --settings '{"modelProvider":"gemini"}' --mode auto -p "Run: echo hi"
warning: --mode auto is not available for this account; continuing in the default mode.
```

agy's enterprise gateway mode (`AGY_LLM_GATEWAY_URL` / `AGY_LLM_GATEWAY_API_KEY`) does offer Auto mode, speaks the same native Gemini protocol (`/v1beta/models/<model>:streamGenerateContent`), and sends its key as `Authorization: Bearer`. The local adapter already does the Databricks authentication and model-name translation, so it can serve gateway mode with small changes:

1. The adapter also accepts its session key as `Authorization: Bearer`.
2. The supervisor sets `AGY_LLM_GATEWAY_URL` / `AGY_LLM_GATEWAY_API_KEY` instead of the Gemini key pair, and the bridge stops seeding `modelProvider: "gemini"` for these launches (gateway mode exits with `modelProvider is set to "gemini" in settings.json, but the GEMINI_API_KEY environment variable is not set`).
3. `AGY_LLM_GATEWAY_MODELS` lists the discovered model services in agy's spelling. Without it, agy's `GET /v1/models` lookup fails against the adapter and agy falls back to its built-in catalog.
4. `AGY_LLM_GATEWAY_TIER_FLASH` / `_PRO` / `_FLASH_LITE` name served models. Auto mode's reviewer, which checks commands that leave the sandbox, runs on the Flash tier; when that tier resolves to a model agy does not recognise, agy sends a thinking budget, Gemini 4 rejects it (`Thinking budget is not supported for this model`), and agy falls back to asking the user.

Omnigent's `default` permission mode passes no `--mode` flag, and agy then starts in Auto wherever it is available, so no permission-mode mapping change is needed.

The investigation and a manual verification with a small shim in front of the adapter (agy 1.5.29, Databricks Unity Gateway) are in https://github.com/Desidero/omnigent/issues/128.

### Steps to reproduce

1. `omni setup` → Antigravity → Configure native agy API key / gateway → Databricks — profile; make it the Gemini default.
2. `omni agy`, then ask: "Run `echo hi`."
3. agy asks for approval; Auto mode is not offered.

### Harness

Antigravity

### Harness mode

Native

### Authentication type

Databricks profile

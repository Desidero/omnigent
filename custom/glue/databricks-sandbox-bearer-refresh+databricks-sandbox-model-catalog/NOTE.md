# databricks-sandbox-bearer-refresh+databricks-sandbox-model-catalog

Joins: deploy/databricks/README.md, omnigent/onboarding/sandboxes/base.py

Both series insert at the same two places. In the Databricks Apps deploy
guide, after the "Stop and resume" paragraph: `databricks-sandbox-bearer-refresh`
a "Proxy bearer renewal" paragraph, `databricks-sandbox-model-catalog` a "Models
in New Chat" paragraph. In `SandboxHostLauncher`, after `bind_owner_credential`:
`databricks-sandbox-bearer-refresh` the `current_proxy_bearer` and
`refresh_proxy_bearer` hooks, `databricks-sandbox-model-catalog` the
`owner_model_options` hook. Neither uses the other. The bearer paragraph comes
first, next to the keepalive text it follows on from.

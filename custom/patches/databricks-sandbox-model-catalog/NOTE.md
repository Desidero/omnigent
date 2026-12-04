# databricks-sandbox-model-catalog

Needs: none
Covers: fe5bab1e728c7f4d

With a Databricks sandbox selected, New Chat lists the models the signed-in
user's own workspace serves for the chosen harness (Claude Code, Claude SDK,
Codex, Pi; Pi with the workspace's open models and its own chat serving
endpoints), spelled as the harness's in-sandbox picker spells them, so a pick
is kept after launch instead of being reset to Default.

- **Turn on:** on with the `databricks` sandbox provider once Databricks
  account connections are configured; `GET /v1/info` then advertises
  `default_models` for that provider.
- **Docs:** [Providers that list their owner's models](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#providers-that-list-their-owners-models),
  [Models in New Chat](../../deploy/databricks/README.md).
- **Upstream:** proposed from `feat/databricks-sandbox-model-catalog`.

## Must hold

- A launcher with `lists_owner_models` and a resolvable `owner_credential_provider` gets an `OwnerModelCatalog` as its provider's `default_model_options`; a provider hook of its own is kept.
- Listings are per owner and harness, cached 5 minutes, shared by concurrent requests, and wait at most 8 seconds; past that or after a failure only the owner's last rows are served, never an expired "no models" answer, and a late listing still fills the cache.
- Listing errors leave the catalog as their type only (`OwnerModelListingFailed`), so the owner's workspace never reaches shared logs; the preview reports `unavailable` and Default stays launchable.
- A hook answer of `None` keeps the preview `unconfigured`, so a harness the provider does not list keeps its ordinary picker.
- The Databricks launcher lists with the owner's own token, only in its pinned workspace (another workspace is refused), and only for claude-native, claude-sdk, codex-native and pi-native.
- Every row is one the harness's own picker reports in the sandbox: Claude Code its Opus, Sonnet and Haiku alias pins (`[1m]` launch spelling); Codex only rows of the installed Codex's `model/list` that the workspace serves; Pi the ids its launch renders from `list_databricks_pi_models`.
- With no Codex on the server to ask, Codex gets no rows and the preview stays `unconfigured` with `reason: "harness_catalog_unavailable"` and the workspace's served ids in `served_models` (cached like rows); a harness the provider does not list, and an agent with its own credentials or profile, get `unconfigured` without a reason.
- An answered listing with no Claude or Codex model raises `NoReachableModels` for those harnesses; Pi's empty listing stays advisory.
- Pi lists ready `llm/v1/chat` serving endpoints on `omnigent-completions` and drops models the MLflow catalog says cannot call tools; `gpt-oss` and Gemini 2.5 stay excluded. A Gemini model whose listing advertises the Gemini wire keeps upstream's native Gemini route under `omnigent-mlflow` ([#15356](https://github.com/omnigent-ai/omnigent/pull/15356)), so its row id is the same.

## Key code

- `omnigent/server/sandbox_model_catalog.py`: `OwnerModelCatalog`, `bind_owner_model_catalogs`, `OwnerModelListingFailed`
- `omnigent/models/databricks_harness_catalog.py`: `databricks_harness_model_options`, `NoServableModels`, `NoHarnessCatalog`
- `omnigent/onboarding/sandboxes/base.py`: `OwnerHarnessCatalogUnavailable`
- `omnigent/models/databricks_model_labels.py`: `databricks_model_display_name`, `databricks_model_sort_key`
- `omnigent/harnesses/pi_native/credentials.py`: `list_databricks_pi_models`, `databricks_pi_model_options`
- `omnigent/onboarding/sandboxes/databricks_sandbox.py`: `owner_model_options`, `lists_owner_models`
- `omnigent/server/app.py`: `bind_owner_model_catalogs` (bound once `owner_credentials` is filled)
- `omnigent/server/routes/sandbox_inference.py`: `model_options` (a `None` answer stays `unconfigured`; a missing harness catalog adds its `reason`)

## Tests

- `tests/server/test_sandbox_model_catalog.py`
- `tests/test_databricks_harness_catalog.py`
- `tests/server/test_sandbox_inference_routes.py::test_gateway_preview_without_a_listing_for_the_harness_stays_unconfigured`
- `tests/server/test_sandbox_inference_routes.py::test_gateway_preview_says_when_the_harness_catalog_is_missing_on_the_server`
- `web/src/hooks/useNewSandboxModelCatalog.test.tsx` (a Databricks sandbox's preview)

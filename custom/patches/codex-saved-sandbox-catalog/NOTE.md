# codex-saved-sandbox-catalog

Needs: databricks-sandbox-model-catalog
Covers: 7c821439e1e0b1e0

New Chat offers Codex the models its last sandbox session reported when the
server cannot list Codex models itself. The owner listing builds Codex rows
from the server's own Codex, so a server without one previewed nothing and
New Chat offered only Default. The preview now says why
(`harness_catalog_unavailable`, with the models the workspace serves), and
New Chat then uses the agent's saved sandbox session catalog, keeping only
rows the workspace still serves. A stopgap until the server can list Codex
models without a local CLI; until one Codex session has run, only Default
shows.

- **Turn on:** on by default.
- **Docs:** none (a fix; the preview's reason is in [Providers that list their owner's models](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#providers-that-list-their-owners-models)).
- **Upstream:** not proposed; fork issue [#69](https://github.com/Desidero/omnigent/issues/69) (stopgap, not its proper fix).

## Must hold

- For a default-models sandbox whose preview is `unconfigured` with `reason: "harness_catalog_unavailable"`, New Chat offers the agent's saved sandbox session catalog, limited to rows whose model is in `served_models`; Default stays selectable.
- Without a saved catalog, when no saved row is still served, and for an `unconfigured` preview without that reason (a harness the provider does not list, an agent with its own credentials or profile), New Chat keeps the ordinary picker.

## Key code

- `web/src/hooks/useNewSandboxModelCatalog.ts`: `useNewSandboxModelCatalog`, `savedCatalogStillServed`
- `web/src/hooks/useSandboxModelOptions.ts`: `SandboxModelOptions`

## Tests

- `web/src/hooks/useNewSandboxModelCatalog.test.tsx` ("when the server cannot list Codex")

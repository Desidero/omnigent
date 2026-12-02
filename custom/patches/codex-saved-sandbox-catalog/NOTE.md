# codex-saved-sandbox-catalog

Needs: sandbox-claude-only-models
Covers: b24e06e8f59f4833

New Chat offers Codex the models its last sandbox session reported when the
server cannot list Codex models itself. The owner listing builds Codex rows by
running a local `codex` binary, so a server without one (such as a Databricks
App) previews nothing and New Chat offered only Default. A stopgap until the
server can list Codex models without a local CLI; until one Codex session has
run, only Default shows.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** not proposed; fork issue [#69](https://github.com/Desidero/omnigent/issues/69) (stopgap, not its proper fix).

## Must hold

- For codex-native on a default-models sandbox whose preview is `unconfigured`, New Chat uses the agent's saved sandbox session catalog when there is one; Default stays selectable.
- Without a saved catalog, and for other harnesses with an `unconfigured` preview, New Chat keeps the ordinary picker.

## Key code

- `web/src/hooks/useNewSandboxModelCatalog.ts`: `useNewSandboxModelCatalog`

## Tests

- `web/src/hooks/useNewSandboxModelCatalog.test.tsx` ("given an unconfigured preview, uses a saved")

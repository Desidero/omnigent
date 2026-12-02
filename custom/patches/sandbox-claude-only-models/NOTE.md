# sandbox-claude-only-models

Needs: claude-native-alias-pick, databricks-sandbox-model-catalog
Covers: 8753ff844c52297b

Claude Code in a sandbox whose provider lists models (`default_models`) is
offered only Claude models. Its own `/model` list in a gateway sandbox names
every gateway model (GPT, Kimi, GLM), and New Chat preferred that saved list
over the owner listing; the session and side-chat menus showed it too. Those
menus now keep only Claude rows (aliases and `[1m]` variants included), after
any fallback to host or launch-preview rows.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** not proposed; fork issue [#68](https://github.com/Desidero/omnigent/issues/68).

## Must hold

- For claude-native on a default-models sandbox host with no bound profile, New Chat's saved session catalog and the session and side-chat model menus list only Claude rows.
- A saved catalog with no Claude row is ignored, so New Chat shows the provider's listing.
- Laptop hosts, providers without `default_models`, bound inference profiles and other harnesses keep their catalogs unchanged.

## Key code

- `web/src/lib/codexNativeModels.ts`: `claudeModelOptions`
- `web/src/hooks/useSandboxSessionCatalog.ts`: `useSandboxClaudeModelOptions`
- `web/src/hooks/useNewSandboxModelCatalog.ts`: `useNewSandboxModelCatalog`
- `web/src/components/composer/sessionPickerInputs.ts`: `useSessionPickerInputs`
- `web/src/components/chat/SideChatSettings.tsx`: `SideChatSettings`

## Tests

- `web/src/hooks/useNewSandboxModelCatalog.test.tsx` ("keeps only Claude models from a saved Claude Code catalog", "useSandboxClaudeModelOptions")
- `web/src/components/composer/sessionPickerInputs.test.ts`

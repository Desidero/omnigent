# pi-managed-model-match

Needs: none
Covers: 48fd6bf7db8cc03b

A Pi model picked in New Chat for a sandbox is kept after launch when the
launched Pi lists the same `system.ai.` model under another provider name
(`omnigent-mlflow/system.ai.X` picked, `databricks-gemini/system.ai.X`
reported). Before, the launch check found no exact row, said the model
"isn't available in this sandbox" and reset the pick.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** not proposed; fork issue [#66](https://github.com/Desidero/omnigent/issues/66) (this is its first fix only).

## Must hold

- For pi-native, a pick with no exact row matches a row naming the same `system.ai.` model under any provider.
- Exact matches still win; other harnesses, unmanaged ids and a managed model the session lacks still reset.

## Key code

- `web/src/lib/codexNativeModels.ts`: `findHarnessModelOption`
- `web/src/hooks/useSandboxLaunchSelectionCheck.ts`: `launchSelectionResets`

## Tests

- `web/src/hooks/useSandboxSessionCatalog.test.ts` ("launchSelectionResets on a Pi catalog")

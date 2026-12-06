# pi-managed-model-match

Needs: none
Covers: 3f1d140cb45ad4c3

A Pi model picked in New Chat for a sandbox is kept after launch when the
launched Pi lists the same `system.ai.` model under another provider name
(`omnigent-mlflow/system.ai.X` picked, `databricks-gemini/system.ai.X`
reported). Before, the launch check found no exact row, said the model
"isn't available in this sandbox" and reset the pick. The composer label and
the session's model picker resolve the pick to the same live row, so the
picker checks that row instead of adding the picked id as a "(current)" row.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** not proposed; fork issue [#66](https://github.com/Desidero/omnigent/issues/66) (this is its first fix only).

## Must hold

- A provider-qualified `system.ai.` pick with no exact row matches a row naming the same `system.ai.` model under any provider, in the launch check, the label and the picker alike.
- Exact ids still win; unmanaged ids and a managed model the session lacks still reset, and the Pi picker keeps showing them as picked.

## Key code

- `web/src/lib/codexNativeModels.ts`: `findNativeModelOption`, `managedModelOption`
- `web/src/lib/composerCapabilities.ts`: `selectedModelForPicker`

## Tests

- `web/src/hooks/useSandboxSessionCatalog.test.ts` ("launchSelectionResets on a Pi catalog")
- `web/src/pages/ChatPage.capabilities.test.ts` ("selects the live Pi row for a pick listed under another provider")

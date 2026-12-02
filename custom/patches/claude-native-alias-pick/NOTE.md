# claude-native-alias-pick

Needs: none
Covers: f330716a28965c1b

A Claude model picked in New Chat for a sandbox now launches. When the
sandbox's model list is not known yet, the picker offers Claude Code's
aliases (Opus, Sonnet, Haiku, Fable), while a gateway-backed session lists
only served ids such as `system.ai.claude-opus-5-5[1m]`. The pick used to
match no row, so the session started on the default model and the picker
reset it ("Opus isn't available in this sandbox"). An alias now names its
family's row: the family's default row, else the row the launch pins the
alias to, else the newest version, preferring the plain spelling over its
`[1m]` sibling.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** proposed from `fix/claude-native-sandbox-alias-pick` (pull request not opened yet).

## Must hold

- A pick that a catalog row spells exactly, or after the `databricks-`/`system.ai.` prefix fold, resolves exactly as before.
- A bare family alias with no row of its own resolves to that family's row by the rule above, the same on the runner and in the web (the web cannot see the launch pin and skips that step).
- A live switch to an alias (`/model`) types the row the launch resolved it to, and the composer label names that same row.
- A family the catalog does not list still falls back to the default and resets the pick; `opus[1m]`, `sonnet_5` and non-Claude ids are not treated as aliases.

## Key code

- `omnigent/models/claude_model_vocabulary.py`: `catalog_row_for_alias`
- `omnigent/harnesses/claude_native/main.py`: `claude_catalog_alias_row`, `claude_catalog_alias_spelling`
- `omnigent/runner/native/orchestration.py`: `_fold_pick`
- `omnigent/runner/native_controls.py`: `_handle_claude_native_model_change`
- `web/src/lib/codexNativeModels.ts`: `findNativeModelOption`, `claudeAliasOption`
- `web/src/lib/composerModelLabel.ts`: `findModelLabelOption`

## Tests

- `tests/test_claude_model_vocabulary.py`: `catalog_row_for_alias` rules
- `tests/runner/test_app_sessions_native_terminals_autocreate.py`: `test_auto_create_claude_terminal_launch_gate_resolves_a_family_alias`
- `tests/runner/test_app_sessions_native_events_options.py`: `test_events_model_change_resolves_a_family_alias_like_the_launch`
- `web/src/pages/modelPicker.test.ts`, `web/src/hooks/useSandboxSessionCatalog.test.ts`, `web/src/lib/composerModelLabel.test.ts`

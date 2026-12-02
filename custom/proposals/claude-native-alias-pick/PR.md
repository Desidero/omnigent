<!-- Draft PR body for the claude-native-alias-pick series; title: fix(claude-native): resolve a family alias pick on a catalog of served ids -->
> Status: not filed. Needs an upstream issue first. Codex-reviewed; its two findings (live `/model` switch and composer label) are fixed.

## Related issue

Closes #TODO (issue to be opened)

## Summary

On a sandbox whose model list New Chat does not know yet, the Claude picker offers Claude Code's aliases (`opus`, `sonnet`, `haiku`, `fable`). A gateway-backed Claude session lists only the ids the gateway serves, such as `system.ai.claude-opus-5-5[1m]`. No row spells `opus`, so the runner's launch check started the default model and reset the pick, and the web showed "opus isn't available in this sandbox. Using the default model." — for every Claude model picked.

- **Alias resolution.** When no catalog row spells a bare family alias, the alias names its family's row: the family's default row, else the row the launch environment pins the alias to (`ANTHROPIC_DEFAULT_<FAMILY>_MODEL`), else the newest version, preferring the plain spelling over its `[1m]` sibling. `catalog_row_for_alias` holds the rule; the launch gate's existing fold step uses it.
- **Live switching.** A `/model` switch to the alias types the same row the launch chose, so switching away and back does not change the model.
- **Web mirror.** `findNativeModelOption` and the composer label apply the same rule (without the environment pin, which the browser cannot see), so the launch check no longer resets the pick and the label shows the model that runs.
- **Unchanged.** Exact and prefix-folded matches win first; a family the catalog does not list still falls back to the default; `opus[1m]`, `sonnet_5` and non-Claude ids are not treated as aliases. An alias never resolves to another family, so the concern in `resolve_claude_native_model_selection` (an alias degrading to the provider default) does not return.

## Test Plan

- `tests/test_claude_model_vocabulary.py`: the rule (default row, pin, newest plain spelling, non-aliases).
- `tests/runner/test_app_sessions_native_terminals_autocreate.py::test_auto_create_claude_terminal_launch_gate_resolves_a_family_alias`: the launch gate folds `opus`/`sonnet` onto the right served id and does not reset the pick.
- `tests/runner/test_app_sessions_native_events_options.py::test_events_model_change_resolves_a_family_alias_like_the_launch`: a live switch to the alias types the launch's row.
- `web/src/pages/modelPicker.test.ts`, `web/src/hooks/useSandboxSessionCatalog.test.ts`, `web/src/lib/composerModelLabel.test.ts`: the web matcher, the launch check and the label.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

A Claude model picked in New Chat for a gateway-backed sandbox now launches instead of falling back to the default model

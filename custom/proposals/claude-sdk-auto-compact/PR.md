<!-- Draft PR body for the claude-sdk-auto-compact series; title: fix(claude-sdk): keep auto-compaction on in Omnigent's launch settings -->
> Status: not filed. Branch `fix/claude-sdk-auto-compact` is pushed.

## Related issue

None. There is no tracking issue; this extends #14666 from claude-native to claude-sdk.

## Summary

**In short:** a user who turns off Claude Code's auto-compaction in their own Claude settings also turns it off for every Omnigent claude-sdk session. When such a session fills its context window, every turn fails with "Prompt is too long" until someone runs `/compact`, which an automation or other unattended session never does. #14666 fixed this for claude-native; this does the same for claude-sdk.

- claude-sdk starts Claude Code with the `user` and `project` setting sources, and the settings it passes (`_claude_settings_payload` in `omnigent/inner/claude_sdk_executor.py`) never set `autoCompactEnabled`. A user, project or local `autoCompactEnabled: false` therefore applies.
- `_claude_settings_payload` now always sets `autoCompactEnabled: true`, like `build_hook_settings` does for claude-native. Claude Code resolves managed policy first, then flag settings (`--settings`), then local, project and user settings, so this value outranks the user's. `DISABLE_AUTO_COMPACT` and managed policy still take precedence, so an explicit opt-out keeps working. The function now always returns a settings string, since there is always at least this key; every caller already handles a non-empty payload.
- `docs/session-compaction.md` gets a short section saying both Claude harnesses keep auto-compaction on and how to opt out.

## Test Plan

- **Unit:** `tests/inner/test_claude_sdk_executor.py::TestGatewayModelVocabulary::test_settings_payload_carries_helper_and_rewrites` now expects `autoCompactEnabled: true` in every payload, including the previously empty one. It fails on main (`None` instead of `{"autoCompactEnabled": true}`) and passes here.
- **Focused suites:** `uv run --no-sync pytest tests/inner/test_claude_sdk_executor.py tests/inner/test_claude_sdk_windows_api_key_helper.py tests/inner/test_claude_sdk_windows_static_helper_session.py tests/inner/test_claude_gateway_shim.py tests/inner/test_claude_managed_sandbox.py -n 8` gives 494 passed, 8 skipped. These cover the other paths that consume the payload: the relay settings file, the Windows static-key helper merge, MCP deny/allow settings and the managed sandbox.
- `test_audit`: the change is one key in a pure serializer, so the existing serializer test is extended at the lowest layer. No E2E is added: the claude-native E2E from #14666 (`tests/e2e/test_claude_native_auto_compact_e2e.py`) already shows Claude Code honoring `autoCompactEnabled` from `--settings` over a user `false`, and claude-sdk hands the same key to the same CLI through the same flag.
- Pre-commit hooks pass on the changed files.

Manual check: put `"autoCompactEnabled": false` in `~/.claude/settings.json`, start a claude-sdk session and fill its context (or point it at a mock with a small window). Claude compacts instead of refusing turns. Then start the runner with `DISABLE_AUTO_COMPACT=1` and confirm it no longer compacts on its own.

## Demo

N/A — backend change; evidence is in the Test Plan.

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [x] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

The claude-native E2E from #14666 covers Claude Code's handling of the flag-settings key; this change only adds the same key to the claude-sdk payload, which the unit test pins.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Claude SDK sessions now compact automatically when their context fills, even if auto-compact is off in your own Claude settings, so long-running sessions and automations keep working (set `DISABLE_AUTO_COMPACT=1` to keep it off).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

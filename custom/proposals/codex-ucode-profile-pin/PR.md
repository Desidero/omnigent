Title: fix(codex-native): mint the gateway token for the provider's profile

## Related issue

Closes #TODO

## Summary

Stacks on `fix/claude-native-databricks-helper-refresh`. On a `kind: databricks` provider, native Codex takes its gateway URL and token command from the saved gateway setup state for the workspace host. That command selects the profile chosen when the setup ran; without `--profile` it is the first `~/.databrickscfg` profile for the host, often `DEFAULT`. With a provider on another profile for the same host (say `work`), Codex minted for `DEFAULT`, or got no token, and failed with "The model provider's token command returned no usable token". Claude Code on the same route already pins the recorded command to the provider's profile.

- `_databricks_codex_gateway` pins the recorded command with the claude-native helper, now shared as `databricks_executor.profile_pinned_token_command`: the provider profile's mint runs first and the recorded command stays as the fallback. The saved gateway URL and refresh cadence are kept.
- When the command is pinned, the structured `auth.command` / `auth.args` are dropped, because Codex would run that argv instead of the pinned helper. `auth.timeout_ms` was sized for the recorded command alone, so it applies only when longer than the default 15 s. A command the helper keeps as is keeps its structured auth.
- Docs: `gateway-token-refresh` in `feature-map/native-harnesses.md`.

Launches without a Databricks profile are unchanged.

## Test Plan

- `tests/harnesses/codex_native/app_server/test_launch_config.py`: `test_build_codex_native_server_pins_the_saved_gateway_login_to_the_profile` (the helper mints `--profile "oss"` before the recorded command) and `test_build_codex_native_server_drops_a_pinned_login_argv_but_keeps_its_deadline` both fail without the fix. The structured-argv cases moved to `_databricks_codex_config_overrides` directly.
- Ran `tests/harnesses/codex_native/app_server/`, `tests/harnesses/claude_native/test_claude_native.py`, `tests/inner/test_databricks_auth_command.py` and `tests/inner/test_codex_executor.py`.

## Demo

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
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

N/A

## Release notes

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Native Codex on a Databricks profile authenticates as that profile even when the gateway setup was done with another profile on the same workspace.

Title: fix(antigravity-native): let a host trust each session's launch folder

## Related issue

Closes #TODO

## Summary

Each native agy session runs with its own `--gemini_dir`. Since #16425 stopped pre-trusting the launch folder, agy's "Do you trust the contents of this project?" prompt appears in every session whose folder is not already in the user's `trustedWorkspaces`, and the answer is saved in that session's copy only. Sessions in new folders, worktrees and managed sandboxes ask again every time, and messages sent from the web UI fail ("agy did not render the pasted message in its input box before submit") until someone answers in the Terminal tab. Managed sandboxes have no trusted folders at all, so every agy session there blocks.

This keeps #16425's default and adds a host opt-in:

- **`runner.antigravity_trust_launch_workspace`** (host config, default off). When true, the resolved launch folder is merged into `trustedWorkspaces` in the session's isolated `settings.json`, never the user's own file. The setting is read at each launch, so it applies to the next session without a restart. A non-boolean value fails the launch with a message naming the key. Managed sandboxes set it through `sandbox.host_config.runner`.
- The trust writer shares the MCP-permissions writer's read and write: it refuses settings outside the session's folder and leaves a file it cannot parse untouched.
- Both launch paths pass the folder: the CLI wrapper (`Path.cwd()`) and runner-orchestrated sessions (the session workspace).
- **Onboarding marker:** the real `cache/onboarding.json` was copied verbatim when *any* completion flag was true. A consumer-only marker (`enterpriseOnboardingComplete: false`) then reopened agy's setup wizard for enterprise, GCP and gateway logins in every session. It is now copied byte for byte only when every flag is true; otherwise every flag is set over its other keys.

Trust lets agy load the folder's own agent settings (workspace skills and hooks) without asking, which is why it stays opt-in. The docs say so.

## Test Plan

- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py`
  - `test_seed_isolated_agy_home_leaves_launch_workspace_untrusted_by_default` (unset, false): only the user's `trustedWorkspaces` are seeded.
  - `test_seed_isolated_agy_home_trusts_launch_workspace_when_host_opts_in`: the folder is added once across repeated seeding; the user's `settings.json` is unchanged.
  - `test_seed_isolated_agy_home_rejects_non_boolean_trust_setting`.
  - `test_workspace_trust_leaves_malformed_settings_untouched` and `test_settings_writers_leave_settings_outside_the_bridge_unchanged` (now covers both settings writers): unreadable, malformed and escaping settings are never replaced.
  - `test_seed_isolated_agy_home_completes_unfinished_real_onboarding_marker`: each single-flag marker gets every flag, other keys kept.
  - `test_seed_isolated_agy_home_prefers_real_onboarding_marker`: an all-true marker is copied byte for byte.
- `tests/e2e/test_antigravity_native_isolated_hooks_e2e.py`: updated for the seed signature.
- Ran the bridge tests and the runtime and CLI agy launch tests with an isolated `OMNIGENT_CONFIG_HOME`.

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

- [x] Yes
- [ ] No

## Changelog

Native agy sessions no longer reopen the setup wizard, and hosts can set `runner.antigravity_trust_launch_workspace: true` to skip the folder trust prompt in new folders and sandboxes.

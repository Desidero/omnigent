# agy-launch-workspace-trust

Needs: none
Covers: cfc396228151720f

Native agy (`omni agy`, antigravity-native) asks "Do you trust the contents of
this project?" for each new folder. Omnigent remembers a yes per folder and host
([upstream #17743](https://github.com/omnigent-ai/omnigent/pull/17743)), but
sessions in new folders, worktrees and managed sandboxes still ask, and web
messages wait or fail until someone answers in the Terminal tab. A host can opt in to
trusting each session's launch folder in the isolated settings. Separately, a
copied onboarding marker that is not complete for every login type (for
example consumer-only) now gets every completion flag set, so the setup wizard
no longer reopens for enterprise, GCP and gateway logins.

- **Turn on:** `runner.antigravity_trust_launch_workspace: true` in the host's
  `~/.omnigent/config.yaml`; for managed sandboxes, under
  `sandbox.host_config.runner` in the server config. Off by default. Read at
  each launch; start a new session. The onboarding marker change is always on.
- **Docs:** "Startup prompts" in
  [Native agy credentials and gateways](../native-agy-gateways.md#startup-prompts).
- **Upstream:** proposed from `fix/agy-launch-workspace-trust`; upstream issue
  and pull request not opened yet. Fork issue:
  https://github.com/Desidero/omnigent/issues/134.

## Must hold

- With the setting unset or false, the isolated `trustedWorkspaces` holds only what the user's own `settings.json` and the host's trust record list.
- With the setting true, the resolved launch folder is in the isolated `trustedWorkspaces` once, however many times the session is seeded; the user's own `settings.json` is never written.
- A non-boolean setting fails the launch with a message naming `runner.antigravity_trust_launch_workspace`.
- Both launch paths (the `omnigent antigravity` CLI wrapper and runner-orchestrated sessions) pass the launch folder.
- A real onboarding marker with every completion flag true is copied byte for byte; any other marker gets every flag set over its other keys.

## Key code

- `omnigent/harnesses/antigravity_native/bridge.py`: `seed_isolated_agy_home`, `agy_launch_workspace_trust_enabled`, `_seed_isolated_agy_workspace_trust`, `_load_isolated_agy_settings`, `_seed_isolated_agy_onboarding_marker`
- `omnigent/harnesses/antigravity_native/main.py`: `_launch_and_record`
- `omnigent/runner/native/orchestration.py`: the `seed_isolated_agy_home` call

## Tests

- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_seed_isolated_agy_home_leaves_launch_workspace_untrusted_by_default`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_seed_isolated_agy_home_trusts_launch_workspace_when_host_opts_in`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_seed_isolated_agy_home_rejects_non_boolean_trust_setting`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_workspace_trust_leaves_malformed_settings_untouched`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_settings_seeders_leave_settings_outside_the_bridge_unchanged`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_seed_isolated_agy_home_completes_unfinished_real_onboarding_marker`
- `tests/harnesses/antigravity_native/test_antigravity_native_bridge.py::test_seed_isolated_agy_home_prefers_real_onboarding_marker`

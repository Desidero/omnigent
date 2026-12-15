# codex-ucode-profile-pin

Needs: claude-native-databricks-helper-refresh
Covers: 5cc6dd8d5f9bee72

Native Codex on a Databricks profile mints its gateway token for the profile
the provider names. Codex took its gateway URL and token command from ucode's
saved state for the workspace, and that command selects the profile ucode
chose at setup: without `--profile`, the first `~/.databrickscfg` profile for
the host, often `DEFAULT`. Codex then minted for the wrong profile, or got no
token, and failed with "The model provider's token command returned no usable
token". The recorded command is now pinned to the provider's profile the way
claude-native's is, and stays only as a fallback; ucode's gateway URL is kept.

- **Turn on:** on by default for `codex-native` on the Databricks profile route.
- **Docs:** `gateway-token-refresh` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/codex-ucode-profile-pin` on top of
  `fix/claude-native-databricks-helper-refresh`; upstream issue and pull request
  not opened yet.

## Must hold

- On the Databricks profile route, Codex keeps ucode's gateway URL and refresh cadence, and its token helper mints for the provider's profile before it runs ucode's recorded command.
- A pinned launch drops ucode's structured `auth.command` and `auth.args`, which would run the recorded command directly; `auth.timeout_ms` applies only when longer than the default 15 s.
- A recorded command that is kept as is (Omnigent's own mint, or the exact helper the profile would get) keeps its structured auth.
- Without a usable ucode entry the profile-derived gateway and helper are unchanged, and launches without a Databricks profile are not affected.
- Claude-native pins its `apiKeyHelper` exactly as before; both harnesses share one helper.

## Key code

- `omnigent/inner/databricks_executor.py`: `profile_pinned_token_command`, `_OMNIGENT_TOKEN_MINT_MODULES`
- `omnigent/harnesses/codex_native/app_server.py`: `_databricks_codex_gateway`
- `omnigent/harnesses/claude_native/main.py`: `_ucode_config_for_profile`

## Tests

- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_build_codex_native_server_pins_the_saved_gateway_login_to_the_profile`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_build_codex_native_server_drops_a_pinned_login_argv_but_keeps_its_deadline`
- `tests/harnesses/codex_native/app_server/test_launch_config.py::test_databricks_codex_config_overrides_keep_a_structured_auth_argv`
- `tests/harnesses/claude_native/test_claude_native.py::test_a_token_command_that_may_not_renew_runs_last`

# claude-native-databricks-helper-refresh

Needs: none
Covers: 2e84ccb09dc184c3

A Claude Code session routed through a Databricks profile (a `kind: databricks`
provider, including a Databricks Sandbox's image profile) keeps working past
its first hour. Its `apiKeyHelper` was the token command ucode recorded, and
only a `databricks auth token` command was rewritten to mint for the profile;
a command that re-prints a cached token (ucode's token file, an exported
bearer) was installed as is, so after about an hour every turn failed with
"API Error: 401 Invalid Token · Please run /login". Such a command now runs
only after the profile's CLI mint, the credential broker (connect profile) and
the databricks-sdk mint all print nothing.

- **Turn on:** on by default for `claude-native` on the Databricks profile
  route.
- **Docs:** `gateway-token-refresh` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/claude-native-databricks-helper-refresh`;
  upstream issue and pull request not opened yet. Same failure as
  https://github.com/omnigent-ai/omnigent/issues/3970 (pi).

## Must hold

- On the Databricks profile route, a recorded token command that is neither a `databricks auth token` command nor Omnigent's broker or sdk mint runs last: after the named profile's CLI mint, the broker (connect profile only), the databricks-sdk mint and the retried CLI mint.
- A recorded `databricks auth token` command keeps its place before the sdk mint, and Omnigent's broker and sdk mint commands are installed unchanged.
- With `DATABRICKS_BEARER` set, the profile mint still wins; the broker, the sdk mint and the recorded command run before the exported bearer, which is the backstop. Callers that pass no recorded command keep the quick mint-then-bearer order.
- Provider `auth_command`s on other routes (key, gateway, local) are used verbatim.
- No token value lands in the helper, its argv or the log: the helper holds the recorded command quoted, and the log names only the profile.
- TODO(owner): on a real Databricks Sandbox, a claude-native automation that runs for over an hour keeps getting answers (not checked: no workspace here).

## Key code

- `omnigent/harnesses/claude_native/main.py`: `_profile_pinned_auth_command`, `_OMNIGENT_TOKEN_MINT_MODULES`
- `omnigent/inner/databricks_executor.py`: `databricks_bearer_token_command`

## Tests

- `tests/harnesses/claude_native/test_claude_native.py::test_a_token_command_that_may_not_renew_runs_last`
- `tests/harnesses/claude_native/test_claude_native.py::test_a_token_command_that_already_mints_is_kept`
- `tests/harnesses/claude_native/test_claude_native.py::test_provider_config_for_native_claude_uses_auth_command_verbatim`
- `tests/inner/test_databricks_auth_command.py::test_a_cached_token_command_runs_only_when_nothing_mints`
- `tests/inner/test_databricks_auth_command.py::test_an_exported_bearer_backstops_a_recorded_command`
- `tests/inner/test_databricks_auth_command.py::test_the_broker_runs_before_a_cached_token_command_on_the_connect_profile`

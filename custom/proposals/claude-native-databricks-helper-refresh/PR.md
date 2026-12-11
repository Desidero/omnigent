Title: fix(claude-native): mint a fresh gateway token before a cached-token helper

## Related issue

Closes #TODO

## Summary

ELI5: Claude Code kept re-reading a saved pass that expires after an hour; now it asks for a new pass first and only falls back to the saved one when it can't get one.

On the Databricks profile route, Claude Code's `apiKeyHelper` is the recorded Claude token command. `_profile_pinned_auth_command` rewrote it into the refreshing `databricks_bearer_token_command` helper only when it contained `databricks auth token`; any other command was installed as is. A command that only re-prints a cached token (a token file read, an exported bearer) cannot renew it, so about an hour into a session every turn failed with `API Error: 401 Invalid Token`. Re-running the helper on a 401 printed the same token.

- `databricks_bearer_token_command` gains a keyword-only `last_resort_command`: a command that may only serve a cached token. It runs after every minting source has printed nothing: the profile's CLI mint (forced refresh, then plain), the credential broker on the managed connect profile, the databricks-sdk mint, and the retried CLI mint.
- With `DATABRICKS_BEARER` set, a caller that passes `last_resort_command` gets the broker, the sdk mint and the recorded command before the exported bearer, so a recorded command that renews its own token is never skipped for a stale bearer. Callers without one keep the quick mint-then-bearer order.
- `_profile_pinned_auth_command` keeps a recorded `databricks auth token` command as today (the fallback before the sdk mint) and installs Omnigent's own broker and sdk mint commands unchanged. Every other recorded command becomes the last resort.
- Provider `auth_command`s on other routes (`key`, `gateway`, `local`) are still used verbatim.
- No token value enters the helper, its argv or the log: the helper holds the recorded command, shell-quoted, and the new log line names only the profile.

```
before:  apiKeyHelper = jq -r .access_token <cached file>          -> expired after ~1h -> 401 every turn
after:   apiKeyHelper = profile CLI mint -> [broker] -> sdk mint -> retry CLI mint -> recorded command
```

Behaviour change: a recorded command that is neither `databricks auth token` nor one of Omnigent's mints used to be installed verbatim ("an enterprise deployment can configure a wholly different token command"). It now runs only when the named profile cannot mint. The profile is already the authority for the `databricks auth token` shape, and the recorded command still runs when the profile has no usable credential.

This is the claude-native counterpart of #3970; it reuses the existing helper instead of probing token expiry.

## Test Plan

- `tests/inner/test_databricks_auth_command.py`: against a fake `databricks` CLI and a stub sdk mint, a cached-token command runs only when the CLI mint and the sdk mint print nothing; with `DATABRICKS_BEARER` set the mint wins, then the sdk mint, then the recorded command, and the bearer only when all print nothing; on the connect profile the broker comes before the sdk mint and the recorded command.
- `tests/harnesses/claude_native/test_claude_native.py`: a cached token file read, an exported bearer and an unknown command each become the last resort of the profile's helper, and the log does not contain the command; an already pinned `databricks auth token` helper and the broker command are kept; a provider `auth_command` on a gateway route, including a cached-token read, is used verbatim.
- Ran `tests/inner/test_databricks_auth_command.py`, `tests/harnesses/claude_native/test_claude_native.py`, `tests/runtime/test_claude_sdk_spawn_env.py`, `tests/runtime/test_provider_spawn_env.py`.
- Not verified against a live Databricks workspace.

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

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

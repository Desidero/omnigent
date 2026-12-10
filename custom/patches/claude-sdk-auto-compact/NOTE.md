# claude-sdk-auto-compact

Needs: none
Covers: af5d4cc679dc7b35

Claude SDK sessions compact automatically when their context fills, even when
a user, project or local Claude setting has `autoCompactEnabled: false`.
claude-sdk now launches Claude Code with `autoCompactEnabled: true` in its
`--settings`, as claude-native already does, so a long-running session or a
continued automation no longer fails every turn with "Prompt is too long"
until someone runs `/compact`.

- **Turn on:** on by default. To keep auto-compaction off, set
  `DISABLE_AUTO_COMPACT=1` in the environment Claude Code starts with, or
  turn it off in managed policy.
- **Docs:** [Session compaction: Automatic compaction in Claude Code](../session-compaction.md#automatic-compaction-in-claude-code).
- **Upstream:** proposed from `fix/claude-sdk-auto-compact` (pull request not
  opened yet); mirrors https://github.com/omnigent-ai/omnigent/pull/14666 for
  claude-sdk.

## Must hold

- Every claude-sdk launch passes `autoCompactEnabled: true` in its settings, whether or not a gateway helper, model rewrites or the connector opt-out are also set.
- A user, project or local `autoCompactEnabled: false` does not turn auto-compaction off in a claude-sdk session.
- `DISABLE_AUTO_COMPACT` and managed policy still turn it off.

## Key code

- `omnigent/inner/claude_sdk_executor.py`: `_claude_settings_payload`

## Tests

- `tests/inner/test_claude_sdk_executor.py::test_settings_payload_carries_helper_and_rewrites`

# claude-native-limit-menu

Needs: none
Covers: 5605e1855f2353cc

When a turn hits a usage limit, Claude shows an error and then a menu. The menu
made the session look as if it was working again for as long as it stayed open,
and whatever waited for the turn to end kept waiting. The session now stays
failed.

- **Turn on:** always on. Needs updated hosts.
- **Docs:** none (fix).
- **Upstream:** to be proposed from `fix/limit-menu-reads-running`; not drafted yet.

## Must hold

- A permission prompt after a failed turn still counts as work: a background agent can ask for one.
- The next turn's own dialogs count as work.

## Key code

- `omnigent/harnesses/claude_native/program_status.py`: `_is_menu_after_failed_turn`
- `omnigent/runner/resource_registry.py`: `session_last_turn_failed`

## Tests

- `tests/runner/test_resource_registry.py::test_usage_limit_menu_does_not_reopen_the_failed_turn`

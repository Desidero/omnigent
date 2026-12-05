# relay-drain-before-wait

Needs: none
Covers: c4d820addc5a7de6

A terminal's program-status relay exits with its terminal on macOS instead
of staying behind forever. When the terminal closed, the relay stopped
reading the inner PTY, SIGKILLed its child and waited for it without a
limit. A child that writes through a reopened `/dev/tty` (as libuv- and
Bun-based CLIs such as Claude Code do) cannot finish exiting on macOS while
its tty output is unread and the PTY master is open, so the relay and its
child waited on each other and each pair kept a PTY and both processes until
reboot ([#14232](https://github.com/omnigent-ai/omnigent/issues/14232)). The
relay now drains the PTY during its 2 s grace period, closes it after the
SIGKILL and before waiting, and waits at most 2 s. The bounded wait follows
[#14233](https://github.com/omnigent-ai/omnigent/pull/14233), which adds only
that and so still holds the PTY open on macOS.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/relay-drain-and-close-before-wait` (pull request not opened yet); issue [#14232](https://github.com/omnigent-ai/omnigent/issues/14232); related pull request [#14233](https://github.com/omnigent-ai/omnigent/pull/14233).

## Must hold

- A child that writes on its way out after the terminal closes finishes its own shutdown during the grace period instead of being SIGKILLed while blocked on output.
- A child still running after the grace period is SIGKILLed, and the PTY master is closed before the relay waits for it.
- The relay reports the child's real exit status when it is reaped; a synthetic SIGKILL status only when the child is never reaped within 2 s.
- The relay restores the terminal and removes its state file even when cleanup fails.

## Key code

- `omnigent/terminals/program_status.py`: `_discard_output`, `relay`

## Tests

- `tests/terminals/test_program_status.py::test_relay_drains_exit_output_after_its_terminal_goes_away`
- `tests/terminals/test_program_status.py::test_relay_closes_the_pty_before_waiting_for_its_child`

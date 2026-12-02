<!--
Draft PR into omnigent-ai/omnigent, to be opened as a draft. Fallback only:
first offer the change on #14233 (comment drafted separately).
Title: fix(terminals): drain and close the relay PTY before waiting for its child
Head: Desidero:fix/relay-drain-and-close-before-wait (one commit, signed off)
Before opening: #14233 (older, open) also closes #14232, so a second PR with
"Closes #14232" may be auto-closed as a duplicate. If #14233 is still open,
open this as a follow-up agreed on that thread; if #14233 has merged, #14232
is closed, so file a follow-up issue (macOS: bounded wait alone still leaves
the child stuck exiting) and close that instead.
-->

## Related issue

Closes #14232

Related: [#14233](https://github.com/omnigent-ai/omnigent/pull/14233) (open, by markhaines) bounds the final wait after SIGKILL. This PR keeps an equivalent bounded wait and adds the two steps that let the child actually exit on macOS.

## Summary

On macOS a terminal's program-status relay can outlive its terminal forever, along with its child. When the terminal closes, the relay stops reading the inner PTY master (its own output write fails, or its grace period ends), SIGKILLs the child and blocks in `os.waitpid(pid, 0)`. A child that writes through a reopened `/dev/tty`, as libuv- and Bun-based CLIs do, cannot finish exiting on macOS while its tty output is unread and the master is open: `ps` shows it as `?Es` with no tty. The relay waits for the child and the child waits for the relay, and each pair keeps a PTY until reboot.

A bounded wait alone ends the relay, but the child stays stuck exiting until the master is closed, which happens only when the relay process exits. The child's real exit status is lost.

`relay()`'s cleanup now:

- drains (discards) the master's output during the existing 2 s grace period, so a child that writes on its way out finishes its own shutdown;
- SIGKILLs a child that is still running, then closes the master **before** waiting, which lets the kernel complete the child's exit;
- waits at most 2 s with `WNOHANG`, keeping the real status, and falls back to a synthetic SIGKILL status only when the child is never reaped (the guard from #14233).

Terminal restore and state-file removal move into an enclosing `finally`, so they run even if that cleanup raises. Closing the master before the SIGKILL was tried and rejected: the child then dies of the hangup instead of the reported SIGKILL.

## Test Plan

- New tests in `tests/terminals/test_program_status.py`, each with a real fork, PTY and child:
  - `test_relay_drains_exit_output_after_its_terminal_goes_away`: the relay's stdout is closed and it gets SIGHUP; the child answers SIGHUP by writing 1 MiB (more than the PTY buffers hold) and then exiting. It checks that the child finished writing rather than being SIGKILLed.
  - `test_relay_closes_the_pty_before_waiting_for_its_child[after-master-close]`: models the macOS behaviour on Linux by hiding the child from `waitpid` until the relay closes the master. It checks that the relay exits with the child's real status (SIGTERM).
  - `[never]`: the child is never reaped. It checks that the relay exits with a SIGKILL status within the bound and removes its state file.
- All three fail on `main`. The `after-master-close` case also fails if the close is moved after the bounded wait, which is what a bounded wait alone does.
- `pytest tests/terminals/ tests/harnesses/claude_native/test_claude_native_program_status.py tests/inner/test_terminal.py`: 625 passed, 2 skipped (Linux).
- Manually on macOS, with the relay in a tmux pane closed by `kill-pane` or `kill-server`, and a stand-in child writing through a reopened `/dev/tty`:
  - Before: a child that writes 100 KB on SIGHUP, or one that ignores SIGHUP and keeps writing, leaves the relay blocked in `wait4` and the child in `?Es`, with the state file left behind.
  - After: relay and child exit within about 0.5 s, the PTYs are released and the state file is removed. The SIGHUP child finishes its shutdown and exits 7 instead of being SIGKILLed.
  - A child writing through its plain stdout fd, or an idle child, never hung, before or after.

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
- [x] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

Linux does not hold a killed child for undrained tty output, so the macOS behaviour is modelled in the tests by gating `waitpid` on the master being closed. The real behaviour was checked by hand on macOS as described in the Test Plan.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

On macOS, closing a terminal no longer leaves its program-status relay and child process running.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

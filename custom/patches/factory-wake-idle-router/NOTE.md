# factory-wake-idle-router

Needs: backport-factory-remote-replica-turns
Covers: b6688b1c0785d1ea

Factory ticket activity reaches a project's Lead (its router session) on a
person's own host even after the Lead's runner shut down while idle: when the
session's host is connected but its runner is not, the delivery starts a
runner on that host, as a message typed in the web UI does, and the turn is
saved and delivered on the notifier's next retry. Needs
`backport-factory-remote-replica-turns`, the upstream code it was written on.

- **Turn on:** on by default.
- **Docs:** none (no documented behavior changes; Factory deliveries now arrive as documented).
- **Upstream:** issue https://github.com/omnigent-ai/omnigent/issues/16118.

## Must hold

- A turn for a session whose host is connected here but whose runner has exited starts that runner in the background and is not accepted yet (retry); once the runner is connected, the next retry saves and delivers it.
- The wake is single-flight per session, never awaited by the delivery, and cancelled on shutdown.
- A runner starts only for a sender who may still post to the session (Editor access, counting the project's); otherwise the turn is dropped and no runner starts. An archived session drops the turn, with no wake.
- A failed wake backs off per session (30 s, doubling with jitter up to 15 min, or the unattended relaunch schedule while the host refuses the launch); the failures are forgotten once the runner connects or another launch replaces the binding.
- A typed message queued behind a saved turn on a connected host starts the exited runner; a regular host that reconnects resumes its sessions' saved inputs.
- With host sharding, another replica saves a turn for a regular host only while the session's runner is live.
- Concurrent deliveries leave one drain per session, which shutdown stops.

## Key code

- `omnigent/server/startup_inputs.py`: `deliver_turn`, `ManagedStartupInputs`, `saves_turn_here`, `drains_here`, `wake_runner`, `deliver_pending`, `_runner_wake_backoff_s`

## Tests

- `tests/server/test_session_turn_delivery.py::test_a_turn_waits_for_the_runner_its_connected_host_starts`
- `tests/server/test_session_turn_delivery.py::test_a_failed_runner_wake_is_retried_soon_then_less_often`
- `tests/server/test_session_turn_delivery.py::test_a_saved_turn_resumes_when_the_host_of_an_exited_runner_reconnects`
- `tests/server/test_session_turn_delivery.py::test_a_turn_for_a_host_on_another_replica_is_saved_by_that_replica`
- `tests/server/test_session_turn_delivery.py::test_concurrent_deliveries_leave_one_drain_that_shutdown_stops`
- `tests/server/test_session_turn_delivery.py::test_a_typed_message_behind_a_saved_turn_starts_the_exited_runner`
- `tests/server/test_session_turn_delivery.py::test_a_runner_starts_only_for_a_sender_who_may_post_to_a_live_session`

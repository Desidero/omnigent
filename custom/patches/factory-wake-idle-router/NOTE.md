# factory-wake-idle-router

Needs: none
Covers: 04f68a8f674191b2

Factory ticket activity reaches a project's Lead (its router session) even
after the Lead's runner shut down while idle, or its managed sandbox stopped:
when the session's host is connected but its runner is not, the delivery
starts a runner on that host, as a message typed in the web UI does; when the
host is a stopped sandbox, it resumes or relaunches the sandbox as its owner
first. The turn is saved and delivered on the notifier's next retry.

- **Turn on:** on by default.
- **Docs:** [Sessions](../../feature-map/sessions.md) (Factory **Team**, **Routing**).
- **Upstream:** issue https://github.com/omnigent-ai/omnigent/issues/16118.

## Must hold

- A turn for a session whose host is connected here but whose runner has exited starts that runner in the background and is not accepted yet (retry); once the runner is connected, the next retry saves and delivers it.
- The wake is single-flight per session, never awaited by the delivery, and cancelled on shutdown.
- A runner starts only for a sender who may still post to the session (Editor access, counting the project's); otherwise the turn is dropped and no runner starts. An archived session drops the turn, with no wake.
- A turn for a session on a managed host that no replica holds (a stopped sandbox) starts the same wake through `ensure_runner_connected(unattended=True)`, which resumes or relaunches the sandbox as the host's owner; nothing is saved until its runner is connected. With host sharding, a host any replica has a fresh liveness record for is not woken, checked again just before the wake starts, and the turn is saved for that replica; a single server trusts its own registry over a row that outlives a dropped tunnel. A wake whose host comes up on another replica is not a failure.
- Known limit: two replicas that find the sandbox stopped at the same moment can both resume it, as typed messages and automations can; exclusion belongs in the shared managed-wake path upstream.
- A failed wake backs off per session (30 s, doubling with jitter up to 15 min, or the unattended relaunch schedule while the host refuses the launch, and for every failed sandbox wake, a missing owner credential included, so the launcher isn't called again before then); the failures are forgotten once the runner connects or another launch replaces the binding.
- Only a server that runs sandboxes, or saves turns for another replica, reads the host row on delivery.
- A typed message queued behind a saved turn on a connected host starts the exited runner; a regular host that reconnects resumes its sessions' saved inputs.
- With host sharding, another replica saves a turn for a regular host only while the session's runner is live.
- Concurrent deliveries leave one drain per session, which shutdown stops.

## Key code

- `omnigent/server/startup_inputs.py`: `deliver_turn`, `ManagedStartupInputs`, `saves_turn_here`, `drains_here`, `wake_runner`, `deliver_pending`, `_runner_wake_backoff_s`

## Tests

- `tests/server/test_session_turn_delivery.py::test_a_turn_waits_for_the_runner_its_connected_host_starts`
- `tests/server/test_session_turn_delivery.py::test_a_turn_waits_for_the_wake_of_its_stopped_sandbox`
- `tests/server/test_session_turn_delivery.py::test_a_failed_runner_wake_is_retried_soon_then_less_often`
- `tests/server/test_session_turn_delivery.py::test_a_runner_that_connects_while_a_failed_wake_is_recorded_leaves_no_backoff`
- `tests/server/test_session_turn_delivery.py::test_a_sandbox_wake_without_the_owners_credential_backs_off_as_a_lasting_refusal`
- `tests/server/test_session_turn_delivery.py::test_a_sandbox_one_replica_woke_is_not_resumed_again_by_another`
- `tests/server/test_session_turn_delivery.py::test_a_saved_turn_resumes_when_the_host_of_an_exited_runner_reconnects`
- `tests/server/test_session_turn_delivery.py::test_a_turn_for_a_host_on_another_replica_is_saved_by_that_replica`
- `tests/server/test_session_turn_delivery.py::test_concurrent_deliveries_leave_one_drain_that_shutdown_stops`
- `tests/server/test_session_turn_delivery.py::test_a_typed_message_behind_a_saved_turn_starts_the_exited_runner`
- `tests/server/test_session_turn_delivery.py::test_a_runner_starts_only_for_a_sender_who_may_post_to_a_live_session`

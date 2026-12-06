# backport-factory-remote-replica-turns

Needs: none
Covers: 4999fec16e8582c0

Upstream's merged commit 5158f2d95e, carried unchanged because it is newer
than `BASE`: with Factory and host sharding on, a Factory turn for a session
whose host or live runner is on another replica is saved there for that
replica to deliver, instead of being retried until it expires. Delivery goes
through an in-process turn-delivery interface. `factory-wake-idle-router` is
written on top of it. Drop this series at the next refresh past 5158f2d95e,
where it applies as empty.

- **Turn on:** on by default (it acts only with Factory and host sharding on).
- **Docs:** none (upstream's commit ships no docs).
- **Upstream:** merged as https://github.com/omnigent-ai/omnigent/pull/16085.

## Must hold

- The patch is upstream's commit 5158f2d95e as merged, with only a `Docs: none` trailer added; nothing else is changed here.
- With Factory and host sharding on, a turn for a session whose host is online elsewhere, or whose runner is live elsewhere, is saved once (by its stable id) and left for that replica; with neither, the caller retries as before.
- Without host sharding, `deliver_turn` reads no host or runner-liveness rows.

## Key code

- `omnigent/planes/api.py`: `TurnDelivery`, `TurnDeliveryRequest`, `TurnDeliveryReply`
- `omnigent/planes/inprocess.py`: `InProcessTurnDelivery`
- `omnigent/server/startup_inputs.py`: `deliver_turn`
- `omnigent/server/app.py`: `InProcessTurnDelivery`

## Tests

- `tests/server/test_session_turn_delivery.py::test_a_turn_is_saved_once_and_delivered_in_order_where_its_runner_is`
- `tests/server/test_factory_tools_and_hooks.py::test_notification_worker_delivers_for_a_scoped_owner_and_obeys_background_gate`

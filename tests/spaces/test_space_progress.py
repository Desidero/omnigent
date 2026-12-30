"""Action progress, derived from the sessions doing the work, through SpaceService."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from omnigent.spaces import progress as progress_module
from omnigent.spaces import service as service_module
from omnigent.spaces.documents import StoreLimits
from omnigent.spaces.progress import (
    Delivery,
    SessionState,
    SessionStateReader,
    derive_ledger_progress,
)
from omnigent.spaces.service import SpaceError, SpaceService
from omnigent.stores.space_store import (
    CapacityExceeded,
    Conflict,
    InvalidInput,
    NotFound,
)
from tests.spaces.conftest import EDIT, READ, Fixture
from tests.spaces.test_space_service import publish_actions_board

NOW = 1_800_000_000


class FakeConversations:
    """Sessions as the conversation store records them; liveness is the runner's stamp."""

    def __init__(self) -> None:
        self.rows: dict[str, SimpleNamespace] = {}
        self.reads: list[tuple] = []

    def add(
        self,
        session_id: str,
        *,
        parent: str | None = None,
        created: int = NOW - 600,
        updated: int = NOW - 600,
        status: str | None = "idle",
        seen: int | None = NOW,
        pending: int = 0,
        labels: dict | None = None,
        background: bool = False,
        bound: bool = False,
        family: str | None = None,
        title: str | None = None,
    ) -> None:
        root = self.rows[parent].root_conversation_id if parent else session_id
        self.rows[session_id] = SimpleNamespace(
            id=session_id,
            created_at=created,
            updated_at=updated,
            parent_conversation_id=parent,
            root_conversation_id=root,
            live_status=status,
            runner_last_seen=seen,
            runner_id="runner_1" if bound else None,
            host_id=None,
            pending_elicitation_count=pending,
            labels=labels or {},
            background_work_running=background,
            family_id=family,
            title=title,
        )

    def set(self, session_id: str, **changes: Any) -> None:
        fields = {"status": "live_status", "updated": "updated_at", "seen": "runner_last_seen"}
        for key, value in changes.items():
            setattr(self.rows[session_id], fields.get(key, key), value)

    def get_conversations(self, ids: list[str]) -> dict:
        return {session_id: self.rows[session_id] for session_id in ids if session_id in self.rows}

    def list_conversations(
        self,
        *,
        limit: int,
        kind: Any,
        include_archived: bool,
        root_conversation_id: str | None = None,
        owned_by: str | None = None,
    ):
        assert kind is None and include_archived
        self.reads.append(("list", root_conversation_id, owned_by, limit))
        rows = [
            row
            for row in self.rows.values()
            if root_conversation_id is None or row.root_conversation_id == root_conversation_id
        ]
        ordered = sorted(rows, key=lambda row: -row.created_at)
        return SimpleNamespace(data=ordered[:limit], has_more=len(ordered) > limit)

    def list_spawn_tree(self, root_conversation_id: str, *, limit: int):
        self.reads.append(("tree", root_conversation_id, limit))
        rows = [
            row for row in self.rows.values() if row.root_conversation_id == root_conversation_id
        ]
        ordered = sorted(rows, key=lambda row: -row.created_at)
        return SimpleNamespace(data=ordered[:limit], has_more=len(ordered) > limit)

    def get_session_families(self, family_ids: list[str]) -> dict:
        self.reads.append(("families", tuple(family_ids), None))
        return {
            family: [row for row in self.rows.values() if row.family_id == family]
            for family in family_ids
        }


@pytest.fixture
def clock(monkeypatch):
    current = {"now": NOW}
    fake_time = SimpleNamespace(time=lambda: current["now"])
    monkeypatch.setattr(service_module, "time", fake_time)
    monkeypatch.setattr(progress_module, "time", fake_time)
    return current


def progress_service(
    spaces: Fixture, conversations: FakeConversations, readable=lambda _: True, actor: int = 1
) -> SpaceService:
    return spaces.service(actor, SessionStateReader(conversations, readable))


def request_and_deliver(
    service: SpaceService, app: dict, card: str, session_id: str = "s_space"
) -> str:
    action = service.request_action(
        app["id"],
        {"action": "run_card", "params": {"cardId": card}, "operation_id": f"req-{card}"},
    )
    service.record_delivery(app["id"], action["id"], {"session_id": session_id})
    return action["id"]


def status(service: SpaceService, app: dict, action_id: str) -> tuple[str, str | None]:
    item = service.action_progress(app["id"], [action_id])["items"][0]
    return item["status"], item.get("reason")


def test_an_action_runs_while_its_space_session_works_and_settles_when_the_session_stops(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "r1"}
    )
    assert status(service, app, action["id"]) == ("pending", None)

    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    assert status(service, app, action["id"]) == ("queued", None)
    conversations.set("s_space", status="running", updated=NOW + 5)
    assert status(service, app, action["id"]) == ("running", None)

    # The agent never reports; the session stopping still ends the action.
    conversations.set("s_space", status="idle", updated=NOW + 60)
    assert status(service, app, action["id"]) == ("finished_unreported", None)

    entry = service.list_actions(app["id"])["items"][0]
    service.update_action(
        app["id"],
        {"id": entry["id"], "if_version": entry["version"], "operation_id": "u", "state": "done"},
    )
    assert status(service, app, action["id"]) == ("done", None)


def test_an_action_waits_while_a_stopped_space_session_wakes_up(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    # The space session's runner stopped long ago.
    conversations.add("s_space", seen=NOW - 3600)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")

    # The delivered message marks the session working before its runner is back: it is starting.
    conversations.set("s_space", status="running", updated=NOW + 1)
    clock["now"] = NOW + 30
    assert status(service, app, action_id) == ("queued", None)
    conversations.set("s_space", seen=NOW + 40)
    clock["now"] = NOW + 45
    assert status(service, app, action_id) == ("running", None)

    # A runner that never comes back still ends the action.
    conversations.set("s_space", seen=NOW - 3600)
    clock["now"] = NOW + 11 * 60
    assert status(service, app, action_id) == ("interrupted", "runner_offline")


def test_a_session_bound_to_a_runner_that_never_reported_in_is_not_online(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    # Bound to a host's runner, with no heartbeat yet: starting, or gone, not in-process.
    conversations.add("s_space", seen=None, bound=True)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")
    conversations.set("s_space", status="running", updated=NOW + 1)

    clock["now"] = NOW + 30
    assert status(service, app, action_id) == ("queued", None)
    clock["now"] = NOW + 11 * 60
    assert status(service, app, action_id) == ("interrupted", "runner_offline")


def test_an_independent_worker_does_not_borrow_its_creators_heartbeat(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", seen=NOW, family="f_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")
    # Started by the space session but bound to its own runner, which never reported in.
    conversations.add(
        "s_worker",
        created=NOW + 1,
        status="running",
        updated=NOW + 1,
        seen=None,
        bound=True,
        labels={"omnigent.created_by_session_id": "s_space"},
        family="f_space",
    )
    conversations.set("s_space", status="idle", updated=NOW + 2, seen=NOW + 11 * 60)

    clock["now"] = NOW + 11 * 60
    # The healthy creator says nothing about the worker's own runner.
    assert status(service, app, action_id) == ("interrupted", "runner_offline")


def test_an_action_stays_running_while_not_every_session_could_be_read(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(progress_module, "MAX_CHILD_SESSIONS", 2)
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")
    # An older worker the action started, then newer, idle children that fill the listing.
    conversations.add(
        "s_worker", parent="s_space", created=NOW + 1, status="running", updated=NOW + 5
    )
    for n in range(3):
        conversations.add(f"s_new{n}", parent="s_space", created=NOW + 10 + n, updated=NOW + 12)
    conversations.set("s_space", updated=NOW + 20)
    clock["now"] = NOW + 30

    assert status(service, app, action_id) == ("running", "sessions_not_all_read")


def test_a_child_session_keeps_the_action_running_after_the_space_session_hands_it_off(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    conversations.add(
        "s_old_child", parent="s_space", created=NOW - 300, status="running", updated=NOW
    )
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")

    conversations.add(
        "s_child",
        parent="s_space",
        created=NOW + 3,
        status="running",
        updated=NOW + 10,
        seen=None,
    )
    conversations.set("s_space", status="idle", updated=NOW + 4)
    # The child runs in the space session's runner and has no stamp of its own.
    assert status(service, app, action_id) == ("running", None)
    conversations.add(
        "s_grandchild",
        parent="s_child",
        created=NOW + 20,
        status="waiting",
        updated=NOW + 20,
        pending=1,
        seen=None,
    )
    conversations.set("s_child", status="idle", updated=NOW + 21)
    assert status(service, app, action_id) == ("needs_input", None)

    # The runner goes away mid-action: the question is still open, so the action still waits for
    # the person. Once it is gone too, the action is interrupted, not left running.
    conversations.set("s_space", seen=NOW - 600)
    assert status(service, app, action_id) == ("needs_input", None)
    conversations.rows["s_grandchild"].pending_elicitation_count = 0
    assert status(service, app, action_id) == ("interrupted", "runner_offline")
    item = service.action_progress(app["id"], [action_id])["items"][0]
    assert "s_old_child" not in item["session_ids"]


def test_the_session_an_agent_records_on_the_action_is_the_one_followed(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    conversations.add("s_worker", created=NOW + 2, status="running", updated=NOW + 5)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")
    entry = service.list_actions(app["id"])["items"][0]
    service.update_action(
        app["id"],
        {
            "id": entry["id"],
            "if_version": entry["version"],
            "operation_id": "u",
            "state": "running",
            "session_id": "s_worker",
        },
    )

    assert status(service, app, action_id) == ("running", None)
    conversations.set("s_worker", status="failed", updated=NOW + 30, labels={})
    assert status(service, app, action_id) == ("interrupted", "session_failed")


def test_a_later_action_waits_while_the_space_session_works_on_an_earlier_one(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", status="running", updated=NOW)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    first = request_and_deliver(service, app, "c1")
    clock["now"] = NOW + 10
    second = request_and_deliver(service, app, "c2")

    assert status(service, app, first) == ("running", None)
    assert status(service, app, second) == ("queued", None)


@pytest.mark.parametrize("unrelated", [False, True], ids=["few", "long_history"])
@pytest.mark.parametrize("settles", ["idle", "offline"])
def test_asking_again_for_an_open_action_joins_it(
    spaces: Fixture,
    clock: dict,
    monkeypatch: pytest.MonkeyPatch,
    unrelated: bool,
    settles: str,
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", status="running", updated=NOW)
    if unrelated:
        # Unrelated sessions, all from before the delivery: they say nothing about this
        # action, so it still settles.
        for n in range(4):
            conversations.add(f"s_other{n}", created=NOW - 900 + n, updated=NOW - 900 + n)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    first = request_and_deliver(service, app, "c1")

    again = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "r2"}
    )
    other = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c2"}, "operation_id": "r3"}
    )
    assert (again["id"], again["merged"]) == (first, True)
    assert other["merged"] is False and other["id"] != first

    if settles == "idle":
        conversations.set("s_space", status="idle", updated=NOW + 60)
        assert status(service, app, first) == ("finished_unreported", None)
    else:
        # Its runner stopped reporting and stayed gone past the start grace.
        conversations.set("s_space", seen=NOW - 3600, runner_id="runner_1")
        clock["now"] = NOW + progress_module.RUNNER_START_GRACE_S + 1
        assert status(service, app, first) == ("interrupted", "runner_offline")
    fresh = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "r4"}
    )
    assert fresh["merged"] is False and fresh["id"] != first


def test_actions_that_never_start_or_never_arrive_are_interrupted(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    delivered = request_and_deliver(service, app, "c1")
    undelivered = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c2"}, "operation_id": "r2"}
    )["id"]

    clock["now"] = NOW + progress_module.START_GRACE_S + 1
    assert status(service, app, delivered) == ("interrupted", "not_started")
    assert status(service, app, undelivered) == ("pending", None)
    clock["now"] = NOW + service_module.UNDELIVERED_TTL_S + 1
    assert status(service, app, undelivered) == ("interrupted", "not_delivered")


def test_a_question_open_on_the_action_session_is_needs_input_whatever_its_runner_reports(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    # The session stopped reporting from its runner, and a question is still open in it.
    conversations.add("s_space", status="idle", pending=1, seen=NOW - 3600)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")

    assert status(service, app, action_id) == ("needs_input", None)
    # Past the start grace period it still waits for the answer, not "never started".
    clock["now"] = NOW + progress_module.START_GRACE_S + 2
    assert status(service, app, action_id) == ("needs_input", None)


def test_deliveries_go_only_to_the_callers_own_space_session_and_unreadable_sessions_stay_private(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", status="running", updated=NOW)
    conversations.add("s_someone_else", status="running", updated=NOW)
    hidden = {"s_someone_else"}
    service = progress_service(
        spaces, conversations, readable=lambda session_id: session_id not in hidden
    )
    app = publish_actions_board(service)
    # Only a session the viewer can read becomes their space session.
    with pytest.raises(NotFound):
        service.set_space_session(app["id"], {"session_id": "s_someone_else"})
    with pytest.raises(NotFound):
        service.set_space_session(app["id"], {"session_id": "s_made_up"})
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "r1"}
    )

    with pytest.raises(InvalidInput):
        service.record_delivery(app["id"], action["id"], {"session_id": "s_someone_else"})
    with pytest.raises(NotFound):
        service.record_delivery(app["id"], "f" * 32, {"session_id": "s_space"})
    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    # Access to the session lost since: its state stays private.
    hidden.add("s_space")
    assert status(service, app, action["id"]) == ("interrupted", "session_unavailable")


def test_progress_of_another_viewers_action_is_its_ledger_state(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", status="running", updated=NOW)
    owner = progress_service(spaces, conversations)
    app = publish_actions_board(owner)
    owner.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(owner, app, "c1")
    spaces.access.share(app, 2, EDIT)
    teammate = progress_service(spaces, conversations, actor=2)

    assert status(teammate, app, action_id) == ("queued", None)
    # Without IDs each viewer gets the actions they are following.
    assert [item["id"] for item in owner.action_progress(app["id"], [])["items"]] == [action_id]
    assert teammate.action_progress(app["id"], [])["items"] == []
    with pytest.raises(InvalidInput):
        owner.action_progress(app["id"], ["a"] * 21)


def test_independent_sessions_and_background_work_keep_an_action_running(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", family="f_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")

    # An independent worker has no parent link, only the label naming the session that started it.
    conversations.add(
        "s_independent",
        created=NOW + 2,
        status="running",
        updated=NOW + 9,
        seen=None,
        labels={"omnigent.created_by_session_id": "s_space"},
        family="f_space",
    )
    conversations.set("s_space", status="idle", updated=NOW + 3)
    assert status(service, app, action_id) == ("running", None)
    item = service.action_progress(app["id"], [action_id])["items"][0]
    assert item["session_ids"] == ["s_space", "s_independent"]

    # A shell the session left running between turns is still the action's work.
    conversations.set("s_independent", status="idle", updated=NOW + 20)
    conversations.set("s_space", background_work_running=True, updated=NOW + 21)
    assert status(service, app, action_id) == ("running", None)
    conversations.set("s_space", background_work_running=False, updated=NOW + 40)
    assert status(service, app, action_id) == ("finished_unreported", None)


def test_progress_rules_without_the_store():
    sessions = {
        "s_space": SessionState(
            "s_space", NOW - 600, NOW + 50, None, "s_space", "idle", True, False, 0, None
        ),
        "s_late": SessionState(
            "s_late", NOW + 40, NOW + 45, "s_space", "s_space", "running", True, False, 0, None
        ),
    }
    progress = derive_ledger_progress(
        [
            ("a1", {"state": "running"}, Delivery("s_space", NOW)),
            ("a2", {"state": "running"}, Delivery("s_space", NOW + 30)),
        ],
        sessions=sessions,
        now=NOW + 60,
    )
    # A child started after the space session took up the second action belongs to it.
    assert progress["a1"].status == "finished_unreported"
    assert progress["a2"].status == "running"
    # While the second action still waits its turn, a child started meanwhile may be the
    # first one's worker, so the first stays running.
    waiting = derive_ledger_progress(
        [
            ("a1", {"state": "running"}, Delivery("s_space", NOW)),
            ("a2", {"state": "queued"}, Delivery("s_space", NOW + 30)),
        ],
        sessions=sessions,
        now=NOW + 60,
    )
    assert waiting["a1"].status == "running"
    # Deliveries in the same second keep the order they were made in.
    same_second = derive_ledger_progress(
        [
            ("b", {"state": "running"}, Delivery("s_space", NOW + 30, sequence=2)),
            ("a", {"state": "running"}, Delivery("s_space", NOW + 30, sequence=1)),
        ],
        sessions=sessions,
        now=NOW + 60,
    )
    assert same_second["a"].status == "finished_unreported"
    assert same_second["b"].status == "running"
    # When not every session that could do the work was read, the work is not called done.
    partial = progress_module.SessionStates(
        {
            **sessions,
            "s_late": SessionState(
                "s_late", NOW + 40, NOW + 45, "s_space", "s_space", "idle", True, False, 0, None
            ),
        }
    )
    partial.complete = False
    unsure = derive_ledger_progress(
        [("a1", {"state": "running"}, Delivery("s_space", NOW))], sessions=partial, now=NOW + 60
    )
    assert unsure["a1"] == progress_module.ActionProgress(
        "running", "sessions_not_all_read", ("s_space", "s_late")
    )
    # A session reported running that has been silent past the limit no longer holds the action.
    silent = {
        **sessions,
        "s_late": SessionState(
            "s_late", NOW + 40, NOW + 45, "s_space", "s_space", "running", True, False, 0, None
        ),
    }
    later = derive_ledger_progress(
        [("a2", {"state": "queued"}, Delivery("s_space", NOW + 30))],
        sessions=silent,
        now=NOW + 45 + progress_module.SILENT_RUNNING_LIMIT_S,
    )
    assert later["a2"] == progress_module.ActionProgress(
        "interrupted", "no_activity", ("s_space", "s_late")
    )


def _woken(status: str, *unstarted: str) -> SessionState:
    """A session whose runner is starting, so it still shows *status* from before."""
    return SessionState(
        "s_space",
        NOW - 600,
        NOW + 5,
        None,
        "s_space",
        status,
        runner_online=False,
        background_work=False,
        pending_inputs=0,
        error_code=None,
        unstarted=frozenset(unstarted),
    )


@pytest.mark.parametrize("status", ["idle", "failed"])
def test_an_action_for_a_starting_session_is_queued(status: str):
    """Its status and activity are from before the message."""

    def progress(space: SessionState, after_s: int) -> str:
        entries = [("a1", {"state": "queued"}, Delivery("s_space", NOW))]
        sessions = {"s_space": space}
        return derive_ledger_progress(entries, sessions=sessions, now=NOW + after_s)["a1"].status

    grace = progress_module.RUNNER_START_GRACE_S
    assert progress(_woken(status, "a1"), 300) == "queued"
    assert progress(_woken(status), 300) != "queued"
    assert progress(_woken(status, "a1"), grace) != "queued"


@pytest.mark.parametrize(
    ("unstarted", "expected"),
    [
        (("a1", "a2"), ("queued", "queued")),
        (("a2",), ("interrupted", "queued")),
        # Recorded in the other order than they were sent.
        (("a1",), ("queued", "interrupted")),
    ],
)
def test_only_actions_still_on_their_way_wait_for_the_session_to_start(
    unstarted: tuple[str, ...], expected: tuple[str, str]
):
    entries = [
        ("a1", {"state": "queued"}, Delivery("s_space", NOW)),
        ("a2", {"state": "queued"}, Delivery("s_space", NOW + 2)),
    ]
    space = _woken("failed", *unstarted)
    progress = derive_ledger_progress(entries, sessions={"s_space": space}, now=NOW + 65)
    assert (progress["a1"].status, progress["a2"].status) == expected


def test_a_deleted_or_archived_space_session_is_no_longer_the_space_session(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    conversations.add("s_space")
    service.set_space_session(app["id"], {"session_id": "s_space"})
    assert service.get_space_session(app["id"])["session_id"] == "s_space"

    conversations.set("s_space", archived=True)
    assert service.get_space_session(app["id"])["session_id"] is None
    conversations.rows.pop("s_space")
    assert service.get_space_session(app["id"])["session_id"] is None

    # The next session started from the space takes its place.
    conversations.add("s_next")
    service.set_space_session(app["id"], {"session_id": "s_next"})
    assert service.get_space_session(app["id"])["session_id"] == "s_next"


def test_the_space_session_status_follows_the_session_and_its_children(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    assert service.space_session_status(app["id"]) == {
        "session_id": None,
        "status": "none",
        "reason": None,
    }

    conversations.add("s_space", status="running", updated=NOW)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    assert service.space_session_status(app["id"])["status"] == "running"
    conversations.set("s_space", status="idle", updated=NOW + 5)
    conversations.add(
        "s_child",
        parent="s_space",
        created=NOW + 2,
        status="waiting",
        updated=NOW + 6,
        pending=1,
        seen=None,
    )
    assert service.space_session_status(app["id"])["status"] == "needs_input"
    conversations.set("s_child", status="idle", updated=NOW + 9)
    assert service.space_session_status(app["id"]) == {
        "session_id": "s_space",
        "status": "idle",
        "reason": None,
    }
    conversations.set("s_space", status="running", seen=NOW - 600)
    assert service.space_session_status(app["id"])["status"] == "interrupted"


def test_the_space_session_status_is_unknown_when_its_tree_was_not_all_read(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(progress_module, "MAX_CHILD_SESSIONS", 2)
    conversations = FakeConversations()
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    conversations.add("s_space", status="idle", updated=NOW)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    # An older, running child past the listing limit; the newer children read are idle.
    conversations.add(
        "s_old", parent="s_space", created=NOW + 1, status="running", updated=NOW + 2
    )
    for n in range(3):
        conversations.add(f"s_new{n}", parent="s_space", created=NOW + 10 + n, updated=NOW + 12)
    clock["now"] = NOW + 30
    assert service.space_session_status(app["id"]) == {
        "session_id": "s_space",
        "status": "unknown",
        "reason": "sessions_not_all_read",
    }


def test_the_space_session_status_ignores_the_owners_other_sessions(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A viewer with many other sessions still gets an answer.
    conversations = FakeConversations()
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    conversations.add("s_space", status="idle", updated=NOW)
    for n in range(4):
        conversations.add(f"s_other{n}", created=NOW + n, updated=NOW + n)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    clock["now"] = NOW + 30
    assert service.space_session_status(app["id"])["status"] == "idle"


def test_the_reader_follows_a_real_conversation_store(db_uri: str, clock: dict) -> None:
    from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore

    store = SqlAlchemyConversationStore(db_uri)
    parent = store.create_conversation(title="Space session", runner_id="runner_1")
    child = store.create_conversation(title="Worker", parent_conversation_id=parent.id)
    # A session it started on its own: in its family, labelled with its creator.
    independent = store.create_conversation(
        title="Independent worker",
        host_id="a" * 32,
        workspace="/work",
        labels={"omnigent.created_by_session_id": parent.id},
    )
    store.add_new_sibling(parent.id, independent.id, user_id=None, move_existing=True)
    store.create_conversation(title="Someone else's work")
    listings: list[dict] = []
    real_list = store.list_conversations

    def list_conversations(**kwargs):
        listings.append(kwargs)
        return real_list(**kwargs)

    store.list_conversations = list_conversations  # type: ignore[method-assign]
    reader = SessionStateReader(store, lambda _session_id: True, user_id="viewer@example.com")

    # The session rows already carry the heartbeat and bindings on each poll.
    store.touch_runner_liveness(["runner_1"], clock["now"])
    with patch.object(
        store, "get_session_connectivity", wraps=store.get_session_connectivity
    ) as connectivity:
        states = reader.read([parent.id])
        store.clear_runner_liveness("runner_1")
        disconnected = reader.read([parent.id])
    connectivity.assert_not_called()
    assert set(states) == {parent.id, child.id, independent.id}
    assert states[child.id].parent_id == parent.id
    assert states[parent.id].runner_online
    assert states[child.id].runner_online
    assert not states[independent.id].runner_online
    assert not disconnected[parent.id].runner_online
    assert not disconnected[child.id].runner_online
    # Bounded reads only: trees through the root index (list_spawn_tree reads it in id order),
    # never a workspace-wide or per-owner listing, which scan the session history.
    assert listings
    assert all(
        call.get("root_conversation_id") is not None and call.get("sort_by") == "id"
        for call in listings
    )
    assert states[parent.id].status == "idle"
    assert reader.available(parent.id)
    store.update_conversation(parent.id, archived=True)
    assert not reader.available(parent.id)
    assert not SessionStateReader(store, lambda _session_id: False).available(child.id)
    assert not reader.available("0" * 32)


@pytest.mark.parametrize("many_sessions", [False, True], ids=["few", "many_sessions"])
def test_a_space_session_that_fails_on_delivery_reports_its_failure_at_once(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch, many_sessions: bool
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space", seen=None)
    if many_sessions:
        # Many sessions, none related: the space session's own failure is known and says
        # what happened.
        for n in range(4):
            conversations.add(f"s_other{n}", created=NOW - 900 + n, updated=NOW - 900 + n)
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    action_id = request_and_deliver(service, app, "c1")

    # The runner failed to start in the same second the message was posted.
    conversations.set(
        "s_space",
        status="failed",
        updated=NOW,
        labels={
            "omnigent.last_task_error_code": "runner_failed_to_start",
            "omnigent.last_task_error_message": "The runner could not start.",
        },
    )
    assert status(service, app, action_id) == ("interrupted", "runner_failed_to_start")
    conversations.set("s_space", labels={})
    assert status(service, app, action_id) == ("interrupted", "session_failed")
    # Asking again starts a fresh request instead of joining the failed one.
    again = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "again"}
    )
    assert again["merged"] is False and again["id"] != action_id


def test_a_repeat_of_an_undelivered_action_says_it_was_never_delivered(
    spaces: Fixture, clock: dict
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    params = {"cardId": "c1"}
    first = service.request_action(
        app["id"], {"action": "run_card", "params": params, "operation_id": "r1"}
    )
    assert first["merged"] is False and first["delivered"] is False
    # The viewer left the New session it opened; asking again joins the open request and
    # says it still needs handing to a session.
    repeat = service.request_action(
        app["id"], {"action": "run_card", "params": params, "operation_id": "r2"}
    )
    assert (repeat["id"], repeat["merged"], repeat["delivered"]) == (first["id"], True, False)

    service.set_space_session(app["id"], {"session_id": "s_space"})
    service.record_delivery(app["id"], first["id"], {"session_id": "s_space"})
    delivered = service.request_action(
        app["id"], {"action": "run_card", "params": params, "operation_id": "r3"}
    )
    assert (delivered["id"], delivered["merged"], delivered["delivered"]) == (
        first["id"],
        True,
        True,
    )
    # The viewer can also cancel an action that waits.
    cancelled = service.update_action(
        app["id"],
        {
            "id": first["id"],
            "if_version": delivered["version"],
            "operation_id": "cancel-1",
            "state": "cancelled",
        },
    )
    assert cancelled["value"]["state"] == "cancelled"
    fresh = service.request_action(
        app["id"], {"action": "run_card", "params": params, "operation_id": "r4"}
    )
    assert fresh["merged"] is False and fresh["id"] != first["id"]


def test_routine_action_delivery_never_runs_out_of_viewer_state(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Segments of two revisions; the viewer's record is rewritten twice per action.
    monkeypatch.setattr(
        service_module,
        "_STATE_STORE_LIMITS",
        StoreLimits(max_revisions_per_record=10_000, revisions_per_segment=2),
    )
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    for n in range(6):
        request_and_deliver(service, app, f"c{n}")
    assert len(service.list_actions(app["id"])["items"]) == 6


@pytest.mark.parametrize("length", [123, 124, 128])
def test_an_action_with_an_operation_id_at_the_length_limit_is_tracked_and_delivered_once(
    spaces: Fixture, clock: dict, length: int
) -> None:
    conversations = FakeConversations()
    conversations.add("s_space")
    service = progress_service(spaces, conversations)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    request = {
        "action": "run_card",
        "params": {"cardId": "c1"},
        "operation_id": "r" + "x" * (length - 1),
    }

    action = service.request_action(app["id"], request)
    assert action["delivered"] is False
    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    assert status(service, app, action["id"]) == ("queued", None)

    replay = service.request_action(app["id"], request)
    assert replay["id"] == action["id"]
    assert replay["delivered"] is True
    assert [item["id"] for item in service.list_actions(app["id"])["items"]] == [action["id"]]


def ask_session(service: SpaceService, app: dict, session_id: str, card: str = "c1", **extra):
    body = {"action": "run_card", "params": {"cardId": card}, "target_session_id": session_id}
    return service.request_action(
        app["id"], {**body, "operation_id": f"req-{session_id}-{card}", **extra}
    )


def allow_sessions(service: SpaceService, app: dict, *session_ids: str) -> dict:
    return service.allow_action_sessions(
        app["id"], {"session_ids": list(session_ids), "revision_id": app["published_revision"]}
    )


def named_sessions_board(
    spaces: Fixture, readable=lambda _: True
) -> tuple[SpaceService, dict, FakeConversations]:
    """A board whose owner has a space session and two other sessions to ask by name."""
    conversations = FakeConversations()
    conversations.add("s_space")
    conversations.add("s_one", title="Session one")
    conversations.add("s_two")
    service = progress_service(spaces, conversations, readable)
    app = publish_actions_board(service)
    service.set_space_session(app["id"], {"session_id": "s_space"})
    return service, app, conversations


def test_an_action_goes_to_a_named_session_only_once_the_viewer_allowed_it(
    spaces: Fixture, clock: dict
) -> None:
    service, app, conversations = named_sessions_board(spaces)
    assert service.action_sessions(app["id"], ["s_one", "s_two"])["items"] == [
        {"session_id": "s_one", "title": "Session one", "available": True, "allowed": False},
        {"session_id": "s_two", "title": None, "available": True, "allowed": False},
    ]
    with pytest.raises(SpaceError) as refused:
        ask_session(service, app, "s_one")
    assert refused.value.code == "PERMISSION_DENIED"
    assert service.list_actions(app["id"])["items"] == []

    allowed = allow_sessions(service, app, "s_one")
    assert [item["session_id"] for item in allowed["items"]] == ["s_one"]
    action = ask_session(service, app, "s_one")
    assert action["value"]["target_session_id"] == "s_one"
    with pytest.raises(SpaceError):
        ask_session(service, app, "s_two")

    # Followed through the session that got it, not the space session.
    service.record_delivery(app["id"], action["id"], {"session_id": "s_one"})
    conversations.set("s_one", status="running", updated=NOW + 5)
    assert status(service, app, action["id"]) == ("running", None)

    service.forget_action_sessions(app["id"])
    assert service.action_sessions(app["id"])["items"] == []
    with pytest.raises(SpaceError):
        ask_session(service, app, "s_one", card="c2")


def test_the_same_action_for_two_sessions_is_two_requests_and_a_retry_keeps_its_session(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one", "s_two")
    one = ask_session(service, app, "s_one")
    two = ask_session(service, app, "s_two")
    general = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c1"}, "operation_id": "general"}
    )
    assert len({one["id"], two["id"], general["id"]}) == 3
    assert not (one["merged"] or two["merged"] or general["merged"])

    assert ask_session(service, app, "s_one")["id"] == one["id"]
    with pytest.raises(Conflict):
        ask_session(service, app, "s_two", operation_id="req-s_one-c1")
    # Joining would leave the second one's retry without an entry of its own.
    again = ask_session(service, app, "s_one", operation_id="another-request")
    assert (again["id"] != one["id"], again["merged"]) == (True, False)


def ask_action(service: SpaceService, app: dict, action: dict) -> dict:
    """The answer a retry of *action*'s request gets."""
    card, target = action["value"]["params"]["cardId"], action["value"]["target_session_id"]
    answer = ask_session(service, app, target, card)
    assert (answer["id"], answer["delivered"]) == (action["id"], True)
    return answer


def start_send(
    service: SpaceService, app: dict, action: dict, session_id: str, attempt: str = "try-1"
) -> dict:
    return service.send_action(
        app["id"], action["id"], {"session_id": session_id, "attempt": attempt}
    )


def hand_over(service: SpaceService, app: dict, action: dict, attempt: str | None = None) -> dict:
    body = {"reason": "unreachable", "attempt": attempt}
    return service.hand_over_action(app["id"], action["id"], body)


def test_only_the_named_session_or_the_space_session_can_take_a_named_action(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one", "s_two")
    action = ask_session(service, app, "s_one")
    with pytest.raises(InvalidInput):
        service.record_delivery(app["id"], action["id"], {"session_id": "s_two"})
    # The space session takes it when its own session couldn't, and then only it.
    handed = hand_over(service, app, action)
    assert handed["value"]["taken_by"] == "space_session"
    assert handed["value"]["target_reason"] == "unreachable"
    assert hand_over(service, app, action)["version"] == handed["version"]
    with pytest.raises(InvalidInput):
        service.record_delivery(app["id"], action["id"], {"session_id": "s_one"})
    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    assert status(service, app, action["id"]) == ("queued", None)

    general = service.request_action(
        app["id"], {"action": "run_card", "params": {"cardId": "c9"}, "operation_id": "general"}
    )
    with pytest.raises(InvalidInput):
        service.record_delivery(app["id"], general["id"], {"session_id": "s_one"})


def test_one_request_keeps_its_entry_and_its_taker_whatever_the_viewer_allows_later(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    # Not allowed: the space session takes it, and the entry says whom it was for.
    first = ask_session(service, app, "s_one", taken_by="space_session")
    assert first["value"]["taken_by"] == "space_session"
    assert first["value"]["target_reason"] == "not_allowed"
    own = ask_session(service, app, "s_space", "c7", taken_by="space_session")
    assert "target_reason" not in own["value"]
    assert first["value"]["target_session_id"] == "s_one"
    other = ask_session(service, app, "s_two", taken_by="space_session")
    assert other["id"] != first["id"]

    allow_sessions(service, app, "s_one")
    again = ask_session(service, app, "s_one")
    assert (again["id"], again["value"]["taken_by"]) == (first["id"], "space_session")
    with pytest.raises(InvalidInput):
        ask_session(service, app, "s_two", "c2", taken_by="someone")


def test_an_action_a_session_took_or_someone_else_asked_for_is_not_handed_over(
    spaces: Fixture, clock: dict
) -> None:
    service, app, conversations = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    action = ask_session(service, app, "s_one")
    spaces.access.share(app, 2, EDIT)
    editor = progress_service(spaces, conversations, actor=2)
    with pytest.raises(NotFound):
        hand_over(editor, app, action)
    with pytest.raises(NotFound):
        start_send(editor, app, action, "s_one")
    mine = service.list_actions(app["id"])["items"][0]["value"]
    assert (mine["target_session_id"], mine["taken_by"]) == ("s_one", "session")

    # The version a send returns is the one its session starts from.
    sent = start_send(service, app, action, "s_one")
    service.record_delivery(app["id"], action["id"], {"session_id": "s_one"})
    with pytest.raises(Conflict):
        hand_over(service, app, action)
    with pytest.raises(NotFound):
        hand_over(service, app, {"id": request_and_deliver(service, app, "c5")})
    with pytest.raises(InvalidInput):
        service.hand_over_action(app["id"], action["id"], {"reason": "bored"})

    # Which session it names, or has it, is between its requester and that session.
    service.update_action(
        app["id"],
        {
            "id": action["id"],
            "if_version": sent["version"],
            "state": "running",
            "session_id": "s_one",
            "operation_id": "take",
        },
    )
    for viewer, session_id in ((service, "s_one"), (editor, None)):
        items = viewer.list_actions(app["id"])["items"]
        value = next(item["value"] for item in items if item["id"] == action["id"])
        assert value["session_id"] == session_id
        progress = viewer.action_progress(app["id"], [action["id"]])["items"][0]
        assert progress["session_id"] == session_id
        named = {"target_session_id", "taken_by", "sending"} & set(value)
        assert len(named) == (3 if viewer is service else 0)


def test_an_action_goes_nowhere_else_once_a_session_may_have_it(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one", "s_two")
    action = ask_session(service, app, "s_one")
    assert action["sent_to"] is None
    with pytest.raises(Conflict):
        start_send(service, app, action, "s_space")

    # Refused, and tried again as the same try: still nobody has it.
    start_send(service, app, action, "s_one")
    start_send(service, app, action, "s_one")
    assert ask_session(service, app, "s_one")["sent_to"] == "s_one"
    # Another tab tries too: a refusal of the one says nothing about the other.
    start_send(service, app, action, "s_one", "try-2")
    for attempt in ("try-1", "try-2", None):
        with pytest.raises(Conflict):
            hand_over(service, app, action, attempt)
    with pytest.raises(Conflict):
        service.send_action(app["id"], action["id"], {"attempt": "try-2", "refused": True})
    assert ask_session(service, app, "s_one")["value"]["taken_by"] == "session"

    # Handed over after its only try was refused, it no longer starts there.
    other = ask_session(service, app, "s_two")
    start_send(service, app, other, "s_two")
    assert hand_over(service, app, other, "try-1")["value"]["taken_by"] == "space_session"
    with pytest.raises(Conflict):
        start_send(service, app, other, "s_two", "try-2")


def test_an_action_the_space_session_may_have_stays_with_it_when_another_is_registered(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    action = ask_session(service, app, "s_one", taken_by="space_session")
    start_send(service, app, action, "s_space")
    service.set_space_session(app["id"], {"session_id": "s_one"})

    assert ask_session(service, app, "s_one")["sent_to"] == "s_space"
    with pytest.raises(Conflict):
        start_send(service, app, action, "s_one", "try-2")
    start_send(service, app, action, "s_space", "try-1")
    with pytest.raises(InvalidInput):
        service.record_delivery(app["id"], action["id"], {"session_id": "s_one"})
    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    again = ask_session(service, app, "s_one")
    assert (again["delivered"], again["sent_to"]) == (True, "s_space")

    # Refused there, one goes to the session registered now.
    second = ask_session(service, app, "s_two", "c2", taken_by="space_session")
    start_send(service, app, second, "s_one")
    service.send_action(app["id"], second["id"], {"attempt": "try-1", "refused": True})
    service.set_space_session(app["id"], {"session_id": "s_space"})
    start_send(service, app, second, "s_space", "try-2")


@pytest.mark.parametrize("delivered", [False, True])
@pytest.mark.parametrize("how", ["archived", "closed", "deleted"])
def test_an_action_a_gone_session_may_have_can_move_on(
    spaces: Fixture, clock: dict, how: str, delivered: bool
) -> None:
    service, app, conversations = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    named = ask_session(service, app, "s_one")
    start_send(service, app, named, "s_one")
    stand_in = ask_session(service, app, "s_two", taken_by="space_session")
    start_send(service, app, stand_in, "s_space")
    if delivered:
        service.record_delivery(app["id"], named["id"], {"session_id": "s_one"})
        service.record_delivery(app["id"], stand_in["id"], {"session_id": "s_space"})
    service.set_space_session(app["id"], {"session_id": "s_two"})
    for session_id in ("s_one", "s_space"):
        if how == "deleted":
            del conversations.rows[session_id]
        elif how == "archived":
            conversations.set(session_id, archived=True)
        else:
            conversations.set(session_id, labels={"omnigent.closed": "true"})

    again = ask_session(service, app, "s_one")
    assert (again["delivered"], again["sent_to"]) == (False, None)
    handed = hand_over(service, app, named, "try-2")
    assert handed["value"]["taken_by"] == "space_session"
    assert ask_session(service, app, "s_two", taken_by="space_session")["sent_to"] is None
    for action in (named, stand_in):
        assert start_send(service, app, action, "s_two", "try-3")["sent_to"] == "s_two"
        service.record_delivery(app["id"], action["id"], {"session_id": "s_two"})
        assert ask_action(service, app, action)["sent_to"] == "s_two"


@pytest.mark.parametrize("delivered", [False, True])
def test_who_may_have_an_action_is_known_after_it_left_the_open_ones(
    spaces: Fixture, clock: dict, delivered: bool
) -> None:
    service, app, conversations = named_sessions_board(spaces)
    action = ask_session(service, app, "s_one", taken_by="space_session")
    start_send(service, app, action, "s_space")
    if delivered:
        service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
        conversations.set("s_space", status="idle", updated=NOW + 5)
    service.set_space_session(app["id"], {"session_id": "s_two"})
    for n in range(20):
        clock["now"] += service_module.UNDELIVERED_TTL_S + 60
        request = {"action": "run_card", "params": {"cardId": f"n{n}"}, "operation_id": f"n{n}"}
        service.request_action(app["id"], request)

    again = ask_session(service, app, "s_one", taken_by="space_session")
    assert (again["id"], again["sent_to"]) == (action["id"], "s_space")
    with pytest.raises(Conflict):
        start_send(service, app, action, "s_two", "try-2")
    # Sent there once more, that is recorded again.
    start_send(service, app, action, "s_space", "try-2")
    service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
    assert ask_action(service, app, action)["sent_to"] == "s_space"


def test_a_request_can_be_retried_right_after_it_left_the_open_ones(
    spaces: Fixture, clock: dict
) -> None:
    service, app, _ = named_sessions_board(spaces)
    action = ask_session(service, app, "s_one", taken_by="space_session")
    clock["now"] += service_module.UNDELIVERED_TTL_S + 60
    ask_session(service, app, "s_one", "c2", taken_by="space_session")
    assert ask_session(service, app, "s_one", taken_by="space_session")["id"] == action["id"]


def test_a_send_can_be_recorded_again_right_after_it_left_the_open_ones(
    spaces: Fixture, clock: dict
) -> None:
    service, app, conversations = named_sessions_board(spaces)
    action = ask_session(service, app, "s_one", taken_by="space_session")
    for attempt in ("try-1", "try-2"):
        start_send(service, app, action, "s_space", attempt)
        service.record_delivery(app["id"], action["id"], {"session_id": "s_space"})
        assert ask_action(service, app, action)["sent_to"] == "s_space"
        clock["now"] += service_module.UNDELIVERED_TTL_S + 60
        conversations.set("s_space", updated=clock["now"])
        viewer = service._viewer_record(service._resolve(app["id"])[0])
        kept = [item for item in viewer.value["open"] if item["id"] != action["id"]]
        space = service._resolve(app["id"])[0]
        service._save_viewer(space, viewer, kept, f"drop-{attempt}")
        assert ask_session(service, app, "s_one", taken_by="space_session")["delivered"] is False


def test_two_hand_overs_at_once_keep_to_the_limit(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "MAX_OPEN_ACTIONS", 1)
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    first, second = (ask_session(service, app, "s_one", card) for card in ("c1", "c2"))
    count, other_tab = service._require_room, [second]

    def count_before_the_other(*args: Any) -> None:
        count(*args)
        if other_tab:
            hand_over(service, app, other_tab.pop())

    monkeypatch.setattr(service, "_require_room", count_before_the_other)
    with pytest.raises(CapacityExceeded):
        hand_over(service, app, first)
    takers = [ask_session(service, app, "s_one", c)["value"]["taken_by"] for c in ("c1", "c2")]
    assert takers == ["session", "space_session"]


def test_an_interrupted_hand_over_keeps_its_own_place(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "MAX_OPEN_ACTIONS", 1)
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    first, second = (ask_session(service, app, "s_one", card) for card in ("c1", "c2"))
    save = service._save_viewer

    def save_then_break(*args: Any) -> None:
        save(*args)
        raise ZeroDivisionError

    with monkeypatch.context() as broken:
        broken.setattr(service, "_save_viewer", save_then_break)
        with pytest.raises(ZeroDivisionError):
            hand_over(service, app, first)
    assert ask_session(service, app, "s_one", "c1")["value"]["taken_by"] == "session"
    with pytest.raises(CapacityExceeded):
        hand_over(service, app, second)
    assert hand_over(service, app, first)["value"]["taken_by"] == "space_session"


def test_a_delivery_to_a_session_gone_since_is_not_recorded(spaces: Fixture, clock: dict) -> None:
    service, app, conversations = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    action = ask_session(service, app, "s_one")
    start_send(service, app, action, "s_one")
    del conversations.rows["s_one"]
    with pytest.raises(Conflict):
        service.record_delivery(app["id"], action["id"], {"session_id": "s_one"})
    assert ask_session(service, app, "s_one")["delivered"] is False


def test_a_closed_session_is_no_space_session(spaces: Fixture, clock: dict) -> None:
    service, app, conversations = named_sessions_board(spaces)
    assert service.get_space_session(app["id"])["session_id"] == "s_space"
    conversations.set("s_space", labels={"omnigent.closed": "true"})
    assert service.get_space_session(app["id"])["session_id"] is None
    closed = service.action_sessions(app["id"], ["s_space"])["items"][0]
    assert closed["available"] is False
    # It can still show the space beside its history.
    linked = service.link_session(app["id"], "s_space", {"linked": True, "handles_actions": False})
    assert [item["id"] for item in linked["items"]] == [app["id"]]
    service.link_session(app["id"], "s_space", {"linked": True})
    assert service.get_space_session(app["id"])["session_id"] is None


def test_a_space_session_shared_since_gets_no_second_message(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, app, _ = named_sessions_board(spaces)
    action = ask_session(service, app, "s_one", taken_by="space_session")
    start_send(service, app, action, "s_space")
    monkeypatch.setattr(service.sessions, "_can_take_actions", lambda _: False)
    with pytest.raises(SpaceError) as refused:
        start_send(service, app, action, "s_space", "try-2")
    assert refused.value.code == "PERMISSION_DENIED"
    # It may still have the first one.
    assert ask_session(service, app, "s_one", taken_by="space_session")["sent_to"] == "s_space"


def test_a_send_is_checked_against_the_allow_when_it_starts(spaces: Fixture, clock: dict) -> None:
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    action = ask_session(service, app, "s_one")
    service.forget_action_sessions(app["id"])
    with pytest.raises(SpaceError) as refused:
        start_send(service, app, action, "s_one")
    assert refused.value.code == "PERMISSION_DENIED"
    assert hand_over(service, app, action)["value"]["taken_by"] == "space_session"


def test_a_hand_over_and_a_send_at_once_do_not_both_go_through(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    action = ask_session(service, app, "s_one")
    check = service._require_only_attempt
    other_tab = [lambda: start_send(service, app, action, "s_one", "other-tab")]

    def check_before_the_other(*args: Any) -> None:
        check(*args)
        if other_tab:
            other_tab.pop()()

    monkeypatch.setattr(service, "_require_only_attempt", check_before_the_other)
    with pytest.raises(Conflict):
        hand_over(service, app, action)
    again = ask_session(service, app, "s_one")
    assert (again["value"]["taken_by"], again["sent_to"]) == ("session", "s_one")


def test_handing_over_keeps_to_the_space_sessions_limit(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "MAX_OPEN_ACTIONS", 1)
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    first, second = (ask_session(service, app, "s_one", card) for card in ("c1", "c2"))
    hand_over(service, app, first)
    with pytest.raises(CapacityExceeded):
        hand_over(service, app, second)
    assert ask_session(service, app, "s_one", "c2")["value"]["taken_by"] == "session"


def test_a_session_the_viewer_cannot_use_is_unavailable_and_says_nothing_more(
    spaces: Fixture, clock: dict
) -> None:
    hidden: set[str] = {"s_two"}
    service, app, _ = named_sessions_board(spaces, lambda session_id: session_id not in hidden)
    unavailable = {"title": None, "available": False, "allowed": False}
    assert service.action_sessions(app["id"], ["s_two", "s_made_up"])["items"] == [
        {"session_id": "s_two", **unavailable},
        {"session_id": "s_made_up", **unavailable},
    ]
    with pytest.raises(NotFound):
        allow_sessions(service, app, "s_one", "s_two")
    assert service.action_sessions(app["id"])["items"] == []

    # Allowed, then no longer the viewer's to use.
    allow_sessions(service, app, "s_one")
    hidden.add("s_one")
    assert service.action_sessions(app["id"], ["s_one"])["items"] == [
        {"session_id": "s_one", **unavailable}
    ]
    with pytest.raises(SpaceError) as refused:
        ask_session(service, app, "s_one")
    assert refused.value.code == "PERMISSION_DENIED"


def test_an_allow_covers_later_versions_only_in_a_space_the_viewer_owns(
    spaces: Fixture, clock: dict
) -> None:
    owner, app, conversations = named_sessions_board(spaces)
    spaces.access.share(app, 2, EDIT)
    editor = progress_service(spaces, conversations, actor=2)
    allow_sessions(owner, app, "s_one")
    # Each viewer's Allow is their own.
    assert editor.action_sessions(app["id"])["items"] == []
    allow_sessions(editor, app, "s_two")

    source = owner.get_revision(app["id"], app["published_revision"])
    fields = ("sdk_version", "capabilities", "collections", "actions")
    revision = owner.create_revision(
        app["id"], {"html": "<main>Next</main>", **{key: source[key] for key in fields}}
    )
    owner.publish(app["id"], {"revision_id": revision["id"], "if_version": app["version"]})

    assert [item["session_id"] for item in owner.action_sessions(app["id"])["items"]] == ["s_one"]
    # The old page may still send, so its Allow is listed to be taken back.
    assert [item["session_id"] for item in editor.action_sessions(app["id"])["items"]] == ["s_two"]
    # The old page, still on screen, may send on; it can't use an Allow for the new version.
    old, new = app["published_revision"], revision["id"]
    assert ask_session(editor, app, "s_two", revision_id=old)["value"]["taken_by"] == "session"
    with pytest.raises(SpaceError):
        ask_session(editor, app, "s_two", "c2")
    editor.allow_action_sessions(app["id"], {"session_ids": ["s_one"], "revision_id": new})
    with pytest.raises(SpaceError):
        ask_session(editor, app, "s_one", "c3", revision_id=old)
    asked = editor.action_sessions(app["id"], ["s_one", "s_two"], old)["items"]
    assert [(item["available"], item["allowed"]) for item in asked] == [
        (False, False),
        (True, True),
    ]
    # A question answered after the page changed was about other code.
    with pytest.raises(Conflict) as changed:
        allow_sessions(editor, app, "s_two")
    assert changed.value.reason == "REVISION_CHANGED"


def test_open_actions_of_named_sessions_do_not_use_up_the_space_sessions(
    spaces: Fixture, clock: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "MAX_OPEN_SESSION_ACTIONS", 2)
    service, app, _ = named_sessions_board(spaces)
    allow_sessions(service, app, "s_one")
    for card in ("c1", "c2"):
        ask_session(service, app, "s_one", card)
    with pytest.raises(CapacityExceeded):
        ask_session(service, app, "s_one", "c3")
    assert request_and_deliver(service, app, "c3")


@pytest.mark.parametrize("ids", [[], "s_one", [f"s_{n}" for n in range(11)], ["not a session"]])
def test_an_allow_names_a_few_real_sessions(spaces: Fixture, clock: dict, ids: Any) -> None:
    service, app, _ = named_sessions_board(spaces)
    with pytest.raises((InvalidInput, NotFound)):
        service.allow_action_sessions(
            app["id"], {"session_ids": ids, "revision_id": app["published_revision"]}
        )


def test_a_viewer_who_cannot_run_actions_names_no_sessions(spaces: Fixture, clock: dict) -> None:
    _, app, conversations = named_sessions_board(spaces)
    spaces.access.share(app, 2, READ)
    reader = progress_service(spaces, conversations, actor=2)
    with pytest.raises(SpaceError):
        reader.action_sessions(app["id"], ["s_one"])
    with pytest.raises(SpaceError):
        allow_sessions(reader, app, "s_one")

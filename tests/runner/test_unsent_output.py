"""``GET /v1/unsent-output``: what the server would lose if this runner stopped now."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from omnigent.native import _native_forwarder_health
from omnigent.runner import app as runner_app
from omnigent.runner import create_runner_app, subagent_work
from omnigent.runner.native import orchestration
from omnigent.spec.types import AgentSpec, ExecutorSpec
from tests.runner.conftest import (
    _BlockingHarnessClient,
    _FakeProcessManager,
    _runner_client,
    _spec_resolver_returning,
    _sse,
)
from tests.runner.helpers import NullServerClient

pytestmark = pytest.mark.asyncio

_PARENT = "5f0d5a5f7f2a4be7b6a13f6a9f1c2d3e"
_CHILD = "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d"


class _SlowServerClient(NullServerClient):
    """Accepts the parent's wake only once *accept* is set."""

    def __init__(self) -> None:
        self.accept = asyncio.Event()

    async def post(self, url: str, **kwargs: Any) -> Any:
        if url != f"/v1/sessions/{_PARENT}/events":
            return await super().post(url, **kwargs)
        await self.accept.wait()
        return httpx.Response(202, request=httpx.Request("POST", f"http://server{url}"), json={})


class _Runner:
    def __init__(
        self,
        app: FastAPI,
        client: httpx.AsyncClient,
        server: _SlowServerClient,
        end_turn: asyncio.Event,
    ) -> None:
        self.app = app
        self.client = client
        self.server = server
        self.end_turn = end_turn

    async def report(self) -> dict[str, Any]:
        response = await self.client.get("/v1/unsent-output")
        assert response.status_code == 200, response.text
        return dict(response.json())

    async def unsent(self) -> dict[str, str]:
        return dict((await self.report())["unsent"])


@pytest.fixture(autouse=True)
def _no_earlier_posts() -> Iterator[None]:
    _native_forwarder_health.clear()
    yield
    _native_forwarder_health.clear()


@pytest_asyncio.fixture
async def runner() -> AsyncIterator[_Runner]:
    server = _SlowServerClient()
    end_turn = asyncio.Event()
    frames = [
        _sse({"type": "response.created", "response": {"id": "resp_1"}}),
        _sse({"type": "response.completed", "response": {"id": "resp_1"}}),
    ]
    spec = AgentSpec(
        spec_version=1,
        name="t",
        executor=ExecutorSpec(type="omnigent", config={"harness": "runner-test-default"}),
    )
    app = create_runner_app(
        process_manager=_FakeProcessManager(  # type: ignore[arg-type]
            _BlockingHarnessClient(frames, end_turn)
        ),
        spec_resolver=await _spec_resolver_returning(spec),
        server_client=server,  # type: ignore[arg-type]
    )
    async with _runner_client(app) as client:
        yield _Runner(app, client, server, end_turn)


async def test_a_finished_sub_agent_counts_until_its_parents_turn_is_over(
    runner: _Runner, monkeypatch: pytest.MonkeyPatch
) -> None:
    created = await runner.client.post(
        "/v1/sessions", json={"session_id": _PARENT, "agent_id": "a" * 32}
    )
    assert created.status_code == 201, created.text
    monkeypatch.setitem(subagent_work._session_inboxes_ref, _PARENT, asyncio.Queue())
    subagent_work.register_subagent_work(
        parent_session_id=_PARENT, child_session_id=_CHILD, agent="researcher", title="auth"
    )
    assert await runner.unsent() == {}
    try:
        finished = await runner.client.post(
            f"/v1/sessions/{_CHILD}/events",
            json={
                "type": "external_session_status",
                "data": {"status": "idle", "output": "Auth is fine.", "turn_completed": True},
            },
        )
        assert finished.status_code == 204, finished.text
        assert await runner.unsent() == {_PARENT: "wake"}

        runner.server.accept.set()
        woken = await runner.client.post(
            f"/v1/sessions/{_PARENT}/events",
            json={
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": "[System: sub-agent finished]"}],
            },
        )
        assert woken.status_code == 202, woken.text

        assert await runner.unsent() == {_PARENT: "turn"}
        runner.end_turn.set()
        async with asyncio.timeout(5.0):
            while await runner.unsent():
                await asyncio.sleep(0.01)
    finally:
        subagent_work.unregister_subagent_work(_CHILD)


async def test_a_message_typed_into_a_native_terminal_counts_until_its_turn_shows(
    runner: _Runner, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The runner's part ends once the prompt is typed; Claude reports the turn a moment later."""
    created = await runner.client.post(
        "/v1/sessions", json={"session_id": _PARENT, "agent_id": "a" * 32}
    )
    assert created.status_code == 201, created.text
    monkeypatch.setattr(runner_app, "is_native_harness", lambda _name: True)
    sent = await runner.client.post(
        f"/v1/sessions/{_PARENT}/events",
        json={
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": "hello"}],
        },
    )
    assert sent.status_code == 202, sent.text
    assert await runner.unsent() == {_PARENT: "turn"}

    runner.end_turn.set()
    async with asyncio.timeout(5.0):
        while (unsent := await runner.unsent()) == {_PARENT: "turn"}:
            await asyncio.sleep(0.01)
    assert unsent == {_PARENT: "typed input"}

    # A local command such as /cost starts no turn, so this can't last.
    monkeypatch.setattr(runner_app, "_NATIVE_TURN_START_S", 0.0)
    assert await runner.unsent() == {}


async def test_a_forwarder_counts_only_while_it_can_still_send(runner: _Runner) -> None:
    outstanding: list[str | OSError | None] = ["transcript", OSError("replaced"), None]

    def unsent() -> str | None:
        answer = outstanding[0]
        if isinstance(answer, OSError):
            raise answer
        return answer

    forwarding = asyncio.create_task(asyncio.Event().wait())
    orchestration._register_auto_forwarder_task(_CHILD, forwarding, unsent=unsent)
    assert await runner.unsent() == {_CHILD: "transcript"}
    outstanding.pop(0)
    assert await runner.unsent() == {_CHILD: "unreadable: OSError"}
    outstanding.pop(0)
    assert await runner.unsent() == {}

    outstanding[:] = ["transcript"]
    forwarding.cancel()
    await asyncio.gather(forwarding, return_exceptions=True)
    assert await runner.unsent() == {}


async def test_recent_forwarder_posts_count(
    runner: _Runner, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Codex's forwarder can't name what is left, but its reply and turn end follow closely."""
    _native_forwarder_health.note_post_success()
    assert list((await runner.unsent()).values()) == ["recent posts"]
    monkeypatch.setattr(runner_app, "_FORWARDER_POSTS_QUIET_S", 0.0)
    assert await runner.unsent() == {}


async def test_a_background_tool_call_is_named_apart_from_output(runner: _Runner) -> None:
    """It can run far longer than output takes to send, so it needs no 30-second limit."""
    call = asyncio.create_task(asyncio.Event().wait())
    runner.app.state.session_async_tasks[_CHILD] = {"handle_1": (call, asyncio.Event())}
    assert await runner.report() == {"unsent": {}, "tool_calls": [_CHILD]}

    call.cancel()
    await asyncio.gather(call, return_exceptions=True)
    assert await runner.report() == {"unsent": {}, "tool_calls": []}

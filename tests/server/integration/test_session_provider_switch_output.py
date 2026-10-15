"""An account switch keeps what the old runner's last turns produced.

The pane reports idle before Claude's last reply is on the server, so these run the real
transcript forwarder and runner app, and stopping the runner stops the forwarder.
"""

from __future__ import annotations

import asyncio
import functools
import json
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from omnigent.harnesses.claude_native import bridge, forwarder
from omnigent.runner import create_runner_app, subagent_work
from omnigent.runner.identity import RUNNER_TUNNEL_TOKEN_HEADER
from omnigent.runner.native import orchestration as runner_native
from omnigent.runner.transports.ws_tunnel.transport import WSTunnelTransport
from omnigent.server.routes.sessions import routes_provider
from omnigent.spec.types import AgentSpec, ExecutorSpec
from tests._helpers.polling import poll_until_async
from tests.budgets import budget
from tests.runner.conftest import (
    _FakeProcessManager,
    _ScriptedHarnessClient,
    _spec_resolver_returning,
)
from tests.server.integration.test_session_provider_switch_http import (
    _OWNER,
    _RUNNER_ID,
    _RUNNER_TOKEN,
    _add_child,
    _Host,
    _session,
    host,  # noqa: F401 - fixture
)

pytestmark = pytest.mark.asyncio


class _Claude:
    """What Claude writes for one session: its transcript, and its hooks through the bridge."""

    def __init__(self, session_id: str, root: Path) -> None:
        self.session_id = session_id
        self.bridge_dir = root / f"bridge-{session_id}"
        self._transcript = root / f"{session_id}.jsonl"
        self._hook("SessionStart", source="startup")

    def _hook(self, name: str, **fields: Any) -> None:
        bridge.record_hook_event(
            self.bridge_dir,
            {
                "hook_event_name": name,
                "session_id": f"claude-{self.session_id}",
                "transcript_path": str(self._transcript),
                **fields,
            },
        )

    def _write(self, role: str, text: str) -> None:
        content = [{"type": "text", "text": text}]
        record = {"type": role, "uuid": f"{role}-1", "message": {"role": role, "content": content}}
        with self._transcript.open("a") as stream:
            stream.write(json.dumps(record) + "\n")

    def take_prompt(self, text: str) -> None:
        self._hook("UserPromptSubmit")
        self._write("user", text)

    def end_turn(self, reply: str) -> None:
        self._write("assistant", reply)
        self._hook("Stop", last_assistant_message=reply)

    def interrupt(self, reply: str) -> None:
        """Leave the turn without a Stop hook, as Escape does."""
        self._write("assistant", reply)


class _Runner:
    """The real runner app and transcript forwarders, reaching the server without a network."""

    def __init__(self, app: FastAPI, server: httpx.AsyncClient, root: Path) -> None:
        self._server_app = app
        self.server = server
        self._root = root
        self.app = app
        self._forwarders: list[asyncio.Task[None]] = []

    def server_client(self, *_args: Any, **_kwargs: Any) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(self._server_app),
            base_url="http://server",
            headers={"X-Forwarded-Email": _OWNER, RUNNER_TUNNEL_TOKEN_HEADER: _RUNNER_TOKEN},
        )

    async def start(self) -> None:
        harness = _FakeProcessManager(_ScriptedHarnessClient([]))
        self.app = create_runner_app(
            process_manager=harness,  # type: ignore[arg-type]
            spec_resolver=await _spec_resolver_returning(
                AgentSpec(
                    spec_version=1,
                    name="t",
                    executor=ExecutorSpec(type="omnigent", config={"harness": "claude-native"}),
                )
            ),
            server_client=self.server_client(),
        )

    async def register_claude_child(self, session_id: str) -> None:
        """Tell the runner what the child runs, so its bare idle isn't taken as a result."""
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(self.app), base_url="http://runner"
        ) as client:
            response = await client.post(
                "/v1/sessions", json={"session_id": session_id, "agent_id": "a" * 32}
            )
        assert response.status_code == 201, response.text

    def launch_claude(self, session_id: str) -> _Claude:
        claude = _Claude(session_id, self._root)
        task = asyncio.create_task(
            forwarder.supervise_forwarder(
                base_url="http://server",
                headers={},
                session_id=session_id,
                bridge_dir=claude.bridge_dir,
                agent_name="claude-native-ui",
                start_at_end=False,
                poll_interval_s=0.05,
            )
        )
        self._forwarders.append(task)
        runner_native._register_auto_forwarder_task(
            session_id,
            task,
            unsent=functools.partial(forwarder.unforwarded_output, claude.bridge_dir),
        )
        return claude

    def kill(self) -> None:
        for task in self._forwarders:
            task.cancel()

    async def report(self, session_id: str, status: str) -> None:
        """Report a status the pane shows, which says nothing about the turn's outcome."""
        response = await self.server.post(
            f"/v1/sessions/{session_id}/events",
            json={"type": "external_session_status", "data": {"status": status}},
            headers={"X-Forwarded-Email": _OWNER, RUNNER_TUNNEL_TOKEN_HEADER: _RUNNER_TOKEN},
        )
        assert response.status_code < 300, response.text

    async def switch(self, session_id: str) -> str:
        response = await self.server.post(
            f"/v1/sessions/{session_id}/provider",
            json={"provider": "max2"},
            headers={"X-Forwarded-Email": _OWNER},
        )
        assert response.status_code == 200, response.text
        return str(response.json()["applied"])

    async def messages(self, session_id: str, role: str = "assistant") -> list[str]:
        response = await self.server.get(
            f"/v1/sessions/{session_id}/items", headers={"X-Forwarded-Email": _OWNER}
        )
        return [
            item["content"][0]["text"]
            for item in response.json()["data"]
            if item["type"] == "message" and item["role"] == role
        ]


@pytest_asyncio.fixture
async def runner(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    host: _Host,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[_Runner]:
    monkeypatch.setattr(bridge, "_TRUSTED_PARENT", tmp_path)
    monkeypatch.setattr(bridge, "_BRIDGE_ROOT", tmp_path)
    monkeypatch.setattr(routes_provider, "_pending_switches", {})
    monkeypatch.setattr(
        "omnigent.server.routes.sessions._ensure_runner_relay_ready", AsyncMock(return_value=None)
    )
    running = _Runner(auth_app, auth_client, tmp_path)
    await running.start()

    async def to_runner(_transport: object, request: httpx.Request) -> httpx.Response:
        return await httpx.ASGITransport(running.app).handle_async_request(request)

    monkeypatch.setattr(WSTunnelTransport, "handle_async_request", to_runner)
    monkeypatch.setattr("omnigent.cli_auth.open_server_client", running.server_client)
    monkeypatch.setattr(
        "omnigent.runner.app.run_background_title", AsyncMock(return_value=None)
    )
    # Anything that still starts Claude gets this instead of a real, signed-in one.
    started = tmp_path / "claude-started"
    stand_in = tmp_path / "bin" / "claude"
    stand_in.parent.mkdir()
    stand_in.write_text(f'#!/bin/sh\necho "$@" >> "{started}"\nexit 1\n')
    stand_in.chmod(0o755)
    monkeypatch.setenv("PATH", str(stand_in.parent), prepend=os.pathsep)
    for module in ("omnigent.runner.native", "omnigent.runner.native.orchestration"):
        # Registering a child must not start a real Claude.
        monkeypatch.setattr(f"{module}._auto_create_claude_terminal", AsyncMock(return_value={}))
    host.on_stop = running.kill
    yield running
    running.kill()
    await asyncio.gather(*running._forwarders, return_exceptions=True)
    assert not started.exists(), started.read_text()


@pytest.mark.parametrize("ending", ["stop-hook", "interrupted"])
async def test_the_last_reply_is_kept_when_the_pane_goes_idle_first(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,  # noqa: F811
    runner: _Runner,
    ending: str,
) -> None:
    session_id = await _session(auth_app, auth_client, db_uri, launched_on="max1")
    claude = runner.launch_claude(session_id)
    claude.take_prompt("Write the story.")
    await runner.report(session_id, "running")
    assert await runner.switch(session_id) == "after_turn"

    await runner.report(session_id, "idle")
    await asyncio.sleep(0.3)
    assert host.stopped == []
    end = claude.end_turn if ending == "stop-hook" else claude.interrupt
    end("The end.")

    launch = await asyncio.wait_for(host.launches.get(), budget(20.0))
    assert (launch.session_id, launch.provider) == (session_id, "max2")
    assert await runner.messages(session_id) == ["The end."]


async def test_a_sub_agents_result_reaches_its_parent_before_the_switch(
    auth_app: FastAPI,
    auth_client: httpx.AsyncClient,
    db_uri: str,
    host: _Host,  # noqa: F811
    runner: _Runner,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The child's pane goes idle first, while its idle parent waits for the result."""
    parent_id = await _session(
        auth_app, auth_client, db_uri, launched_on="max1", harness="claude-sdk"
    )
    child_id = _add_child(db_uri, parent_id, harness="claude-native")
    inbox: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    monkeypatch.setitem(subagent_work._session_inboxes_ref, parent_id, inbox)
    subagent_work.register_subagent_work(
        parent_session_id=parent_id, child_session_id=child_id, agent="researcher", title="auth"
    )
    await runner.register_claude_child(child_id)
    claude = runner.launch_claude(child_id)
    claude.take_prompt("Look into auth.")
    await runner.report(child_id, "running")
    assert await runner.switch(parent_id) == "after_turn"

    await runner.report(child_id, "idle")
    await asyncio.sleep(0.3)
    assert host.stopped == []
    claude.end_turn("Auth is fine.")

    result = await asyncio.wait_for(inbox.get(), budget(20.0))
    assert (result["status"], result["output"]) == ("completed", "Auth is fine.")
    assert host.stopped == []
    await poll_until_async(lambda: host.stopped, timeout_s=budget(20.0), interval_s=0.05)
    assert host.stopped == [_RUNNER_ID]
    assert await runner.messages(child_id) == ["Auth is fine."]
    [wake] = await runner.messages(parent_id, "user")
    assert "researcher/auth finished (completed)" in wake
    subagent_work.unregister_subagent_work(child_id)

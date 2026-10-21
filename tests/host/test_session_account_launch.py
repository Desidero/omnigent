"""A runner launched for a chosen account gets that account and nothing of another's.

The launch frame is the one a child session created with ``provider`` produces, so
this follows the choice from the host's launch to the files Claude and Codex read.
"""

from __future__ import annotations

import json
import os
import subprocess
import tomllib
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
import yaml

from omnigent.host.connect import HostProcess
from omnigent.host.frames import (
    HARNESS_NOT_CONFIGURED_ERROR_CODE,
    HostLaunchRunnerFrame,
    HostLaunchRunnerResultFrame,
)
from omnigent.onboarding.provider_config import SESSION_PROVIDER_ENV
from tests._helpers.providers import isolate_provider_resolution
from tests.harnesses.codex_native.app_server._support import (
    _disable_codex_startup_rpc,
    _set_codex_version,
    _test_app_server,
)
from tests.host.test_connect import _cleanup_host, _make_host_process
from tests.runner.test_app_claude_native_launch_args import (
    _auto_create_claude_terminal_for_test,
    _launch_claude_with,
    bridge_dir,  # noqa: F401 - fixture
)

_TOKEN = "sk-ant-oat01-fake-account-token"


def _login_dir(directory: Path, name: str) -> Path:
    """Write a fake Claude and Codex login directory whose every file names *name*."""
    directory.mkdir(parents=True)
    (directory / ".credentials.json").write_text(
        json.dumps({"claudeAiOauth": {"accessToken": name, "refreshToken": name}})
    )
    (directory / "settings.json").write_text(json.dumps({"model": name}))
    (directory / ".claude.json").write_text(
        json.dumps({"mcpServers": {f"{name}-mcp": {"command": name}}})
    )
    (directory / "auth.json").write_text(json.dumps({"tokens": {"access_token": name}}))
    (directory / "config.toml").write_text(f'[mcp_servers.{name}-mcp]\ncommand = "{name}"\n')
    return directory


@pytest.fixture
def accounts(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Path]:
    """Configure a host whose defaults are the parent's accounts."""
    config_home = isolate_provider_resolution(monkeypatch, tmp_path / "config")
    monkeypatch.delenv(SESSION_PROVIDER_ENV, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr("omnigent.onboarding.secrets.load_secret", {"claude-token": _TOKEN}.get)
    directories = {
        name: _login_dir(tmp_path / name, name)
        for name in ("claude-parent", "claude-child", "codex-parent", "codex-child")
    }
    providers = {
        name: {
            "kind": "subscription",
            "cli": name.partition("-")[0],
            "config_dir": str(directory),
            "default": name.endswith("-parent"),
        }
        for name, directory in directories.items()
    }
    providers["claude-token"] = {
        "kind": "subscription",
        "cli": "claude",
        "token_ref": "keychain:claude-token",
    }
    (config_home / "config.yaml").write_text(yaml.safe_dump({"providers": providers}))
    # The host itself was started from a shell on the parent's accounts.
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(directories["claude-parent"]))
    monkeypatch.setenv("CODEX_HOME", str(directories["codex-parent"]))
    monkeypatch.setattr("omnigent.host.connect.harness_is_configured", lambda _harness: True)
    return directories


async def _launch(
    tmp_path: Path, provider: str, harness: str
) -> tuple[HostLaunchRunnerResultFrame, dict[str, str] | None]:
    """Launch a runner for *provider*; return the result and the runner's environment."""
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    host: HostProcess = _make_host_process()
    popen = subprocess.Popen
    spawned: list[dict[str, str]] = []

    def _spawn(_args: list[str], **kwargs: object) -> subprocess.Popen[bytes]:
        env = kwargs.get("env")
        # The host starts helpers through the same call.
        if isinstance(env, dict) and "OMNIGENT_RUNNER_TUNNEL_BINDING_TOKEN" in env:
            spawned.append(env)
        return popen(["sleep", "10"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    frame = HostLaunchRunnerFrame(
        request_id="req",
        binding_token="token",
        workspace=str(workspace),
        session_id="conv_child",
        harness=harness,
        provider=provider,
    )
    try:
        with patch("omnigent.host.connect.subprocess.Popen", side_effect=_spawn):
            result = await host._handle_launch(frame)
    finally:
        _cleanup_host(host)
    return result, spawned[0] if spawned else None


def _become_runner(monkeypatch: pytest.MonkeyPatch, env: dict[str, str]) -> None:
    """Give this process the account variables the spawned runner would see."""
    for name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", SESSION_PROVIDER_ENV):
        if name in env:
            monkeypatch.setenv(name, env[name])
        else:
            monkeypatch.delenv(name, raising=False)


async def test_claude_child_on_another_account_uses_its_login_settings_and_mcp_servers(
    accounts: dict[str, Path],
    bridge_dir: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from omnigent.claude_paths import claude_config_dir
    from omnigent.harnesses.claude_native.bridge import claude_global_config_path
    from omnigent.harnesses.claude_native.main import resolve_native_claude_config
    from omnigent.onboarding.provider_config import load_config
    from omnigent.runner.resource_registry import SessionResourceRegistry

    config = load_config()
    result, runner_env = await _launch(tmp_path, "claude-child", "claude-native")
    assert result.status == "launched", result.error
    assert runner_env is not None
    _become_runner(monkeypatch, runner_env)
    registry = Mock(spec=SessionResourceRegistry)
    registry.launch_required_terminal.side_effect = RuntimeError("stop before Claude")
    # The launch helper below empties the config file's other readers.
    for module in ("provider_config", "subscription_accounts"):
        monkeypatch.setattr(f"omnigent.onboarding.{module}.load_config", lambda: config)

    _launch_claude_with(monkeypatch, launch_config=resolve_native_claude_config(spec=None))
    with pytest.raises(RuntimeError, match="stop before Claude"):
        await _auto_create_claude_terminal_for_test(
            monkeypatch,
            session_id="conv_child",
            workspace=bridge_dir,
            registry=registry,
        )

    launched = registry.launch_required_terminal.call_args
    spec = next(v for v in (*launched.args, *launched.kwargs.values()) if hasattr(v, "env_unset"))
    pane_env = {k: v for k, v in {**os.environ, **spec.env}.items() if k not in spec.env_unset}
    login_dir = Path(pane_env["CLAUDE_CONFIG_DIR"])
    assert login_dir == claude_config_dir() == accounts["claude-child"]
    assert json.loads((login_dir / "settings.json").read_text())["model"] == "claude-child"
    # Claude reads its user-level MCP servers from this file.
    global_config = json.loads(claude_global_config_path(bridge_dir, pane_env).read_text())
    assert set(global_config["mcpServers"]) == {"claude-child-mcp"}
    launch_text = " ".join([spec.command, *spec.args])
    assert "--strict-mcp-config" not in launch_text
    assert "--setting-sources" not in launch_text
    assert "claude-parent" not in launch_text + json.dumps(spec.env)


async def test_codex_child_on_another_account_uses_its_login_and_mcp_servers(
    accounts: dict[str, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    result, runner_env = await _launch(tmp_path, "codex-child", "codex-native")
    assert result.status == "launched", result.error
    assert runner_env is not None
    _become_runner(monkeypatch, runner_env)
    _disable_codex_startup_rpc(monkeypatch)
    _set_codex_version(monkeypatch, (0, 129, 0))
    codex_home = tmp_path / "private-codex-home"
    server = _test_app_server(tmp_path, codex_home, tmp_path / "bridge", tmp_path / "workspace")

    await server.start()
    try:
        assert (codex_home / "auth.json").resolve() == accounts["codex-child"] / "auth.json"
        assert (codex_home / ".credentials.json").samefile(
            accounts["codex-child"] / ".credentials.json"
        )
        config = (codex_home / "config.toml").read_text()
        servers = set(tomllib.loads(config)["mcp_servers"])
        assert "codex-child-mcp" in servers
        assert "codex-parent" not in config
    finally:
        await server.close()


async def test_a_chosen_account_that_cannot_run_never_starts_a_runner(
    accounts: dict[str, Path], tmp_path: Path
) -> None:
    """The host has a working default, and must not use it instead."""
    (accounts["claude-child"] / ".credentials.json").unlink()

    result, runner_env = await _launch(tmp_path, "claude-child", "claude-native")

    assert (result.status, result.error_code) == ("failed", HARNESS_NOT_CONFIGURED_ERROR_CODE)
    assert "'claude-child' is not logged in" in str(result.error)
    assert runner_env is None


async def test_a_token_account_is_named_to_the_runner_but_its_token_is_not(
    accounts: dict[str, Path], tmp_path: Path
) -> None:
    """Every process the runner starts inherits its environment."""
    result, runner_env = await _launch(tmp_path, "claude-token", "claude-native")

    assert result.status == "launched", result.error
    assert runner_env is not None
    assert runner_env[SESSION_PROVIDER_ENV] == "claude-token"
    assert "CLAUDE_CODE_OAUTH_TOKEN" not in runner_env
    assert _TOKEN not in runner_env.values()

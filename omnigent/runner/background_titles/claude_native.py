"""Background title generation through isolated Claude Code print mode."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import tempfile
from pathlib import Path

from omnigent.debug_logging import runner_primary_session_id
from omnigent.runner.background_titles.service import (
    BACKGROUND_TITLE_INFERENCE_TIMEOUT_SECONDS,
    BackgroundTitleContext,
    build_background_title_instructions,
)
from omnigent.runner.identity import strip_runner_auth_secrets
from omnigent.telemetry.surface import CLIENT_SURFACE_ENV_VAR

_logger = logging.getLogger("omnigent.runner.background_titles.claude_native")


def _log_account_skip(error: Exception) -> None:
    """Log why a title was skipped, by error type only: a message may quote provider config."""
    _logger.warning(
        "background Claude Code title skipped: could not use the session's account (%s)",
        type(error).__name__,
        extra={"session_id": runner_primary_session_id()},
    )


def _account_checked_env(
    env: dict[str, str], pinned: str | None, *, claude_login: bool, cwd: str
) -> dict[str, str]:
    """
    Return *env* with the session account's token, checked as the terminal launch checks it.

    :param env: The helper's environment without an account token.
    :param pinned: The provider the session's agent pins, which wins over the session's account.
    :param claude_login: Whether Claude signs in with its own login or a token account's token,
        not a gateway credential.
    :param cwd: The helper's working directory, e.g. ``"/tmp/omnigent-claude-title-x1"``.
    :raises OmnigentError: When the account is not usable here, or *env* would start Claude on
        another login directory or token.
    """
    from omnigent.harnesses.claude_native.bridge import claude_launch_config_dir
    from omnigent.onboarding.subscription_accounts import (
        claude_account_env,
        require_session_account_dir,
    )

    if claude_login:
        env = {**env, **claude_account_env(pinned)}
    require_session_account_dir(
        "claude", claude_launch_config_dir(Path(cwd), env), env, pinned=pinned
    )
    return env


async def generate_background_title(context: BackgroundTitleContext) -> str | None:
    """Generate a title with an isolated Claude Code print-mode process."""
    from omnigent._platform import resolve_cli_binary
    from omnigent.claude_launcher import resolve_claude_launch
    from omnigent.harnesses.claude_native.bridge import (
        ClaudeNativeHookInterpreterMismatchError,
        validate_claude_hook_interpreter_compatibility,
    )
    from omnigent.harnesses.claude_native.main import (
        build_native_claude_terminal_env,
        resolve_native_claude_config,
    )
    from omnigent.onboarding.provider_config import session_provider_name
    from omnigent.runner.native.orchestration import (
        _claude_native_pinned_provider,
        _claude_terminal_env_unset,
    )

    pinned = _claude_native_pinned_provider(context.session_spec)
    try:
        claude_config = await asyncio.to_thread(
            resolve_native_claude_config, spec=context.session_spec
        )
    except Exception as error:  # match the native terminal's auth fallback
        if pinned is not None or session_provider_name() is not None:
            # The session or its agent chose the account: never title it on another login.
            _log_account_skip(error)
            return None
        _logger.warning(
            "background Claude Code title could not resolve provider config; "
            "falling back to Claude Code's native login",
            exc_info=True,
            extra={"session_id": runner_primary_session_id()},
        )
        claude_config = None
    effective_model = (
        context.title_model
        or context.spawn_env.get("HARNESS_CLAUDE_SDK_MODEL")
        or context.model_override
        or (claude_config.model if claude_config is not None else None)
    )
    args = [
        "--safe-mode",
        "--system-prompt",
        build_background_title_instructions(context.additional_instructions),
        "-p",
        f"<user_message>\n{context.prompt}\n</user_message>",
        "--tools",
        "",
        # The helper runs outside the session sandbox: never load the workspace's project or
        # local settings, whose credential helpers and env would run or apply on the host.
        "--setting-sources",
        "user",
        "--output-format",
        "text",
        "--no-session-persistence",
        "--effort",
        "low",
    ]
    if effective_model:
        args.extend(("--model", effective_model))
    settings: dict[str, object] = {}
    if claude_config is not None:
        if claude_config.api_key_helper:
            settings["apiKeyHelper"] = claude_config.api_key_helper
        if claude_config.model_overrides:
            settings["modelOverrides"] = claude_config.model_overrides
    if settings:
        args.extend(("--settings", json.dumps(settings)))

    command, launch_args = resolve_claude_launch("claude", args)
    if command == "claude":
        # Mirrors the check in _auto_create_claude_terminal: this bare
        # "claude" is resolved against this process's PATH by
        # create_subprocess_exec's env=... below, so validate the same
        # binary that will actually run. Degrades to a skipped title
        # (like the config-resolution fallback above) rather than raising,
        # since a background title is best-effort, not session-critical.
        resolved_claude = resolve_cli_binary("claude")
        if resolved_claude is not None:
            try:
                validate_claude_hook_interpreter_compatibility(resolved_claude)
            except ClaudeNativeHookInterpreterMismatchError:
                _logger.warning(
                    "background Claude Code title skipped: %s is Windows-native "
                    "under WSL and cannot run Omnigent's hook command",
                    resolved_claude,
                )
                return None
    # The helper is not the runner: keep the runner's control-plane credentials out of it.
    env = strip_runner_auth_secrets(os.environ)
    env.update(
        build_native_claude_terminal_env(
            claude_config, client_surface=context.spawn_env.get(CLIENT_SURFACE_ENV_VAR)
        )
    )
    for name in _claude_terminal_env_unset(claude_config):
        env.pop(name, None)

    # A fresh directory, not context.cwd: the session workspace is tenant-authored content and
    # this process is not sandboxed.
    with tempfile.TemporaryDirectory(prefix="omnigent-claude-title-") as title_cwd:
        try:
            env = await asyncio.to_thread(
                _account_checked_env,
                env,
                pinned,
                claude_login=claude_config is None or claude_config.subscription_auth,
                cwd=title_cwd,
            )
        except Exception as error:  # noqa: BLE001 - any config error skips the title
            _log_account_skip(error)
            return None
        process = await asyncio.create_subprocess_exec(
            command,
            *launch_args,
            cwd=title_cwd,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            async with asyncio.timeout(BACKGROUND_TITLE_INFERENCE_TIMEOUT_SECONDS):
                stdout, stderr = await process.communicate()
        except (TimeoutError, asyncio.CancelledError):
            if process.returncode is None:
                process.kill()
            with contextlib.suppress(Exception):
                await process.wait()
            raise

    if process.returncode != 0:
        detail = stderr.decode(errors="replace").strip()
        _logger.warning(
            "background Claude Code title failed returncode=%s detail=%s",
            process.returncode,
            detail[-1000:],
            extra={"session_id": runner_primary_session_id()},
        )
        return None
    return stdout.decode(errors="replace").strip()

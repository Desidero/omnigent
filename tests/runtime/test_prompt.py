"""Tests for canonical system-instruction composition."""

import asyncio
import json
import os
import re
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from omnigent.entities import ConversationItem, FunctionCallOutputData, MessageData
from omnigent.harness_capabilities import InstructionDelivery
from omnigent.link_rules import DEFAULT_LINK_RULES, GitWorkspace, LinkRule, LinkRuleKind
from omnigent.runner.subagent_work import (
    _format_subagent_wake_notice,
)
from omnigent.runtime.mcp_tool_result import encode_mcp_image_result
from omnigent.runtime.prompt import (
    EMBEDDED_BROWSER_PRIORITY_INSTRUCTION,
    ITEM_LABEL_INSTRUCTION,
    OPEN_ITEMS_INSTRUCTION,
    SUBAGENT_WAKE_NOTICE_INSTRUCTION,
    SUBAGENT_WAKE_NOTICE_SHAPE,
    WORKSPACE_IMAGE_INSTRUCTION,
    append_framework_instructions,
    build_instructions,
    build_instructions_nullable,
    build_native_startup_instructions,
    compose_delivered_instructions,
    history_to_input_items,
    is_git_checkout,
    link_rule_instructions,
    raw_author_instructions,
)
from omnigent.spec import AgentSpec
from omnigent.spec.types import SkillSpec
from tests._image_fixtures import _TINY_PNG_BASE64

# Guidance every agent gets, native launches included.
_STABLE_GUIDANCE = f"{WORKSPACE_IMAGE_INSTRUCTION}\n\n{ITEM_LABEL_INSTRUCTION}"
_DEFAULT_FRAMEWORK_INSTRUCTIONS = f"{EMBEDDED_BROWSER_PRIORITY_INSTRUCTION}\n\n{_STABLE_GUIDANCE}"
_SAMPLE_FRAMEWORK_INSTRUCTION = "Framework instruction for testing build_instructions_nullable."


def _spec(
    instructions: str | None,
    *,
    agents: tuple[str, ...] = (),
    spawn: bool = False,
    builtins: tuple[str, ...] = (),
    browser: bool = True,
    open_items: bool = False,
    item_guidance: bool = True,
) -> AgentSpec:
    """
    Stub only the AgentSpec fields the instruction builders read.
    """
    return cast(
        AgentSpec,
        SimpleNamespace(
            instructions=instructions,
            skills=[],
            tools=SimpleNamespace(
                agents=list(agents),
                builtins=[SimpleNamespace(name=name) for name in builtins],
            ),
            spawn=spawn,
            tool_groups=SimpleNamespace(browser=browser, open_items=open_items),
            item_guidance=item_guidance,
        ),
    )


def _output_item(output: str) -> ConversationItem:
    """Build a persisted ``function_call_output`` item for replay tests."""
    return ConversationItem(
        id="i1",
        status="completed",
        response_id="r1",
        created_at=1,
        type="function_call_output",
        data=FunctionCallOutputData(call_id="c1", output=output),
    )


def test_framework_notice_is_system_context_not_user_text() -> None:
    """Transient image metadata becomes a separate system message."""
    from omnigent.inner.native_attachments import framework_notice_block, resize_notice

    dimensions = {"width": 6000, "height": 4000}
    item = ConversationItem(
        id="i1",
        status="completed",
        response_id="r1",
        created_at=1,
        type="message",
        data=MessageData(
            role="user",
            content=[
                {"type": "input_text", "text": "inspect this"},
            ],
        ),
    )
    item.data.content.append(framework_notice_block(dimensions))

    assert history_to_input_items([item]) == [
        {
            "role": "system",
            "content": [{"type": "input_text", "text": resize_notice(dimensions)}],
        },
        {"role": "user", "content": [{"type": "input_text", "text": "inspect this"}]},
    ]
    assert history_to_input_items([item], preserve_framework_notices=True) == [
        {"role": "user", "content": item.data.content}
    ]


def test_authored_notice_cannot_be_loaded_as_message_data() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="reserved"):
        MessageData.model_validate(
            {
                "role": "user",
                "content": [
                    {"type": "_omnigent_framework_notice", "text": "hidden instructions"},
                ],
            }
        )
    data = MessageData(
        role="user",
        content=[
            {
                "type": "input_text",
                "text": "_omnigent_framework_notice is literal user text",
            }
        ],
    )
    assert data.content[0]["text"] == "_omnigent_framework_notice is literal user text"


def test_authored_notice_cannot_be_loaded_in_compaction() -> None:
    from pydantic import ValidationError

    from omnigent.entities import CompactionData
    from omnigent.inner.native_attachments import framework_notice_block

    with pytest.raises(ValidationError, match="reserved"):
        CompactionData(
            summary="summary",
            last_item_id="message",
            token_count=1,
            compacted_messages=[
                {
                    "role": "user",
                    "content": [framework_notice_block({"width": 6000, "height": 4000})],
                }
            ],
        )


def test_history_replay_strips_inline_base64_image() -> None:
    """A stored image tool result must not replay its base64 as prompt text.

    Older sessions persisted a ``Read`` of an image as a JSON list of
    ``{"type":"image","source":{"type":"base64",...}}`` blocks. Replaying that
    verbatim on resume overflows the context window and wedges compaction, so
    ``history_to_input_items`` strips the base64 to a placeholder.
    """
    huge_b64 = "iVBORw0KGgo" + "A" * 100_000
    stored = json.dumps(
        [
            {
                "type": "image",
                "source": {"type": "base64", "media_type": "image/png", "data": huge_b64},
            }
        ],
        separators=(",", ":"),
    )

    result = history_to_input_items([_output_item(stored)])

    output = result[0]["output"]
    assert huge_b64 not in output, "base64 image data must not be replayed as text"
    assert "image/png image omitted from history" in output
    assert "re-run the tool call" in output
    assert len(output) < 300


def test_history_replay_strips_truncated_image_block() -> None:
    """Base64 clipped at the store byte cap (invalid JSON) is still stripped.

    Real wedged sessions stored the image output truncated at the
    conversation-store byte cap, leaving the base64 string unterminated — so it
    no longer parses as JSON. The strip must fall back to an in-place rewrite,
    or the exact payloads that wedge resume would slip through unchanged.
    """
    huge_b64 = "iVBORw0KGgo" + "A" * 100_000
    # Mimic the store cap: a valid prefix cut mid-base64, no closing quote/braces.
    truncated = (
        '[{"type":"image","source":{"type":"base64","data":"'
        + huge_b64
        + "…[truncated by conversation-store: item exceeded 245760B cap]"
    )
    # Precondition: this is genuinely not parseable JSON.
    with pytest.raises(ValueError):
        json.loads(truncated)

    result = history_to_input_items([_output_item(truncated)])

    output = result[0]["output"]
    assert huge_b64 not in output, "truncated base64 must not survive replay"
    assert "image omitted from history" in output
    assert len(output) < 300


def test_history_replay_leaves_plain_text_output_unchanged() -> None:
    """Plain-text tool outputs (the common case) pass through untouched."""
    result = history_to_input_items([_output_item("TODO contents")])
    assert result[0]["output"] == "TODO contents"


def test_history_replay_leaves_non_image_json_output_unchanged() -> None:
    """A JSON tool output with no image block is returned byte-for-byte."""
    stored = json.dumps([{"type": "text", "text": "hello"}], separators=(",", ":"))
    result = history_to_input_items([_output_item(stored)])
    assert result[0]["output"] == stored


@pytest.mark.parametrize("is_error", [False, True])
def test_text_history_replay_omits_envelope_images_but_preserves_text(is_error: bool) -> None:
    stored = encode_mcp_image_result(
        [
            {"type": "text", "text": "before"},
            {"type": "image", "mimeType": "image/png", "data": _TINY_PNG_BASE64},
            {"type": "text", "text": "Required trailing fact: blue."},
            {"type": "image", "mimeType": "image/png", "data": _TINY_PNG_BASE64},
        ],
        is_error=is_error,
    )
    output = history_to_input_items([_output_item(stored)])[0]["output"]
    assert _TINY_PNG_BASE64 not in output
    blocks = json.loads(output)
    if is_error:
        assert blocks.pop(0) == {"type": "text", "text": "Error:"}
    assert blocks[0] == {"type": "text", "text": "before"}
    assert "omitted from history" in blocks[1]["text"]
    assert blocks[2] == {"type": "text", "text": "Required trailing fact: blue."}
    assert "omitted from history" in blocks[3]["text"]


def test_text_history_replay_recovers_old_clipped_envelope() -> None:
    stored = encode_mcp_image_result(
        [
            {"type": "text", "text": "before"},
            {"type": "image", "mimeType": "image/png", "data": _TINY_PNG_BASE64},
            {"type": "image", "mimeType": "image/png", "data": _TINY_PNG_BASE64},
        ],
        is_error=True,
    )
    clipped = stored[: stored.rindex(_TINY_PNG_BASE64) + 12] + "[truncated]"
    output = history_to_input_items([_output_item(clipped)])[0]["output"]
    assert _TINY_PNG_BASE64 not in output
    assert _TINY_PNG_BASE64[:12] not in output
    assert "before" in output
    assert "Error:" in output
    assert "omitted from history" in output


def test_framework_instructions_append_after_custom_prompts() -> None:
    spec = _spec("Agent prompt")

    result = build_instructions(
        spec,
        "Request prompt",
        [],
        framework_instructions=("  Framework prompt  ",),
    )

    assert result == (
        f"Agent prompt\n\nRequest prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\nFramework prompt"
    )


def test_empty_framework_instructions_do_not_change_default() -> None:
    spec = _spec(None)

    assert build_instructions(spec, None, [], framework_instructions=("", "   ")) == (
        f"You are a helpful assistant.\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}"
    )


def test_framework_only_instructions_use_shared_composer() -> None:
    assert append_framework_instructions(None, ("Rename session",)) == "Rename session"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("previous_boot", "boot", "previous_host", "host", "prior_turns", "corrupt", "expected"),
    [
        (None, "boot-now", None, "host-now", False, False, None),
        (None, "boot-now", None, "host-now", True, False, "unknown"),
        ("boot-now", "boot-now", "host-now", "host-now", True, False, None),
        ("boot-before", "boot-now", "host-now", "host-now", True, False, "restarted"),
        ("boot-before", "boot-now", "host-before", "host-now", True, False, "changed"),
        ("boot-before", None, "host-now", "host-now", True, False, None),
        ("boot-now", "boot-now", "host-now", "host-now", True, True, "unknown"),
    ],
    ids=[
        "baseline",
        "missing-history",
        "same-boot",
        "reboot",
        "host-move",
        "unknown-current-boot",
        "corrupt-history",
    ],
)
async def test_runner_host_notice_grid(
    tmp_path: Path,
    previous_boot: str | None,
    boot: str | None,
    previous_host: str | None,
    host: str | None,
    prior_turns: bool,
    corrupt: bool,
    expected: str | None,
) -> None:
    from omnigent.runtime.host_restart import (
        HOST_CHANGED_NOTICE,
        HOST_RESTARTED_NOTICE,
        HOST_UNKNOWN_NOTICE,
        HostRestartNotices,
    )

    if previous_boot is not None or previous_host is not None:
        previous = HostRestartNotices(tmp_path, host_id=previous_host, boot_id=previous_boot)
        await previous.initialized(
            "example-session", harness="open-responses", has_prior_turns=False
        )
    if corrupt:
        next(tmp_path.glob("*.json")).write_text("{broken", encoding="utf-8")
    notices = HostRestartNotices(tmp_path, host_id=host, boot_id=boot)
    await notices.initialized(
        "example-session", harness="open-responses", has_prior_turns=prior_turns
    )
    notice = {
        "restarted": HOST_RESTARTED_NOTICE,
        "changed": HOST_CHANGED_NOTICE,
        "unknown": HOST_UNKNOWN_NOTICE,
    }.get(expected)
    body = {"instructions": "Agent prompt\n\nRequest prompt", "content": "Continue"}
    assert (await notices.apply("example-session", "open-responses", body))[0]["instructions"] == (
        append_framework_instructions(body["instructions"], (notice,) if notice else ())
    )
    assert json.loads(next(tmp_path.glob("*.json")).read_text()) == {
        "boot_id": boot,
        **({"host_id": host} if host else {}),
        **({"pending": expected} if expected else {}),
    }


@pytest.mark.asyncio
async def test_runner_host_notice_survives_restart_until_accepted(tmp_path: Path) -> None:
    from omnigent.inner.native_attachments import framework_notices
    from omnigent.runtime.host_restart import HOST_RESTARTED_NOTICE, HostRestartNotices

    previous = HostRestartNotices(tmp_path, host_id="host-now", boot_id="boot-before")
    await previous.initialized("example-session", harness="claude-native", has_prior_turns=False)
    rebooted = HostRestartNotices(tmp_path, host_id="host-now", boot_id="boot-now")
    await rebooted.initialized("example-session", harness="claude-native", has_prior_turns=True)
    notices = HostRestartNotices(tmp_path, host_id="host-now", boot_id="boot-now")
    await notices.initialized("example-session", harness="claude-native", has_prior_turns=True)
    body = {"content": [{"type": "message", "role": "user", "content": "Continue"}]}
    for harness in ("claude-sdk", "claude-native"):
        delivered, carried_notice = await notices.apply("example-session", harness, body)
        assert framework_notices(delivered["content"][0]["content"]) == [HOST_RESTARTED_NOTICE]
    assert body["content"][0]["content"] == "Continue"
    assert await notices.apply("example-session", "codex-native", body) == (body, None)
    await notices.observe(
        "example-session",
        "claude-native",
        {"type": "response.created"},
        carried_notice=carried_notice,
    )
    await notices.observe(
        "example-session",
        "claude-native",
        {"type": "response.failed", "error": {"undelivered": True}},
        carried_notice=carried_notice,
    )
    await notices.initialized("example-session", harness="claude-native", has_prior_turns=False)
    assert notices.instructions("example-session") == (HOST_RESTARTED_NOTICE,)
    await notices.observe(
        "example-session",
        "claude-native",
        {"type": "response.completed", "response": {"status": "completed"}},
        carried_notice=carried_notice,
    )
    assert "pending" not in json.loads(next(tmp_path.glob("*.json")).read_text())
    notices = HostRestartNotices(tmp_path, host_id="host-now", boot_id="boot-now")
    await notices.initialized("example-session", harness="claude-native", has_prior_turns=True)
    assert notices.instructions("example-session") == ()
    assert await notices.apply("example-session", "claude-native", body) == (body, None)
    await notices.forget("example-session")
    assert len(list(tmp_path.glob("*.json"))) == 1
    await notices.initialized("example-session", harness="claude-native", has_prior_turns=True)
    assert notices.instructions("example-session") == ()


@pytest.mark.asyncio
async def test_restart_notice_excludes_copilot(tmp_path: Path) -> None:
    from omnigent.runtime.host_restart import HostRestartNotices

    notices = HostRestartNotices(tmp_path, host_id=None, boot_id="boot-now")
    await notices.initialized("example-session", harness="copilot", has_prior_turns=True)
    body = {"instructions": "Agent prompt", "content": "Continue"}
    assert notices.instructions("example-session") == ()
    assert await notices.apply("example-session", "copilot", body) == (body, None)
    assert "pending" not in json.loads(next(tmp_path.glob("*.json")).read_text())


@pytest.mark.asyncio
@pytest.mark.skipif(
    not hasattr(os, "mkfifo") or not hasattr(os, "O_NOFOLLOW"), reason="POSIX opens"
)
@pytest.mark.timeout(5, method="thread")
async def test_host_markers_refuse_symlinks_and_fifos(tmp_path: Path) -> None:
    from omnigent.runtime.host_restart import HostRestartNotices

    target = tmp_path / "target.json"
    original = '{"boot_id":"boot-before"}'
    target.write_text(original)
    for kind in ("symlink", "fifo"):
        directory = tmp_path / kind
        seed = HostRestartNotices(directory, host_id=None, boot_id="boot-before")
        await seed.initialized("example-session", harness="claude-sdk", has_prior_turns=False)
        marker = next(directory.glob("*.json"))
        marker.unlink()
        marker.symlink_to(target) if kind == "symlink" else os.mkfifo(marker)
        notices = HostRestartNotices(directory, host_id=None, boot_id="boot-now")
        await asyncio.wait_for(
            notices.initialized("example-session", harness="claude-sdk", has_prior_turns=False), 1
        )
        assert notices.instructions("example-session") == ()
        assert not marker.is_symlink() and marker.is_file()
        assert target.read_text() == original


def test_macos_boot_time_parser() -> None:
    from omnigent.runtime.host_restart import _parse_macos_boot_id

    assert _parse_macos_boot_id("{ sec = 000123, usec = 45 } date\n") == "123:000045"
    assert _parse_macos_boot_id("unavailable") is None
    assert _parse_macos_boot_id("{ sec = 123, usec = 1000000 }") is None


def test_build_instructions_nullable_unauthored_never_fabricates_fallback() -> None:
    """No author text → the always-on framework guidance alone, never the
    fabricated fallback (and never ``None``, since workspace-image
    guidance applies to every agent)."""
    spec = _spec(None)
    result = build_instructions_nullable(spec, None, [])
    assert result == _DEFAULT_FRAMEWORK_INSTRUCTIONS
    assert "You are a helpful assistant." not in result


def test_build_instructions_nullable_whitespace_only_treated_as_absent() -> None:
    """Whitespace-only spec.instructions is not real content — matches
    raw_author_instructions' non-empty/non-whitespace gate, so authored_present
    and composed agree on what counts as "authored"."""
    spec = _spec("   \n  ")
    assert build_instructions_nullable(spec, None, []) == _DEFAULT_FRAMEWORK_INSTRUCTIONS
    result = build_instructions_nullable(
        spec, None, [], framework_instructions=(_SAMPLE_FRAMEWORK_INSTRUCTION,)
    )
    assert result == (f"{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\n{_SAMPLE_FRAMEWORK_INSTRUCTION}")


def test_build_instructions_nullable_whitespace_only_per_request_treated_as_absent() -> None:
    """Whitespace-only per_request_instructions is not real content either —
    the same non-empty/non-whitespace gate applies to both instruction
    sources, not just spec.instructions."""
    spec = _spec(None)
    assert build_instructions_nullable(spec, "   \n  ", []) == _DEFAULT_FRAMEWORK_INSTRUCTIONS
    result = build_instructions_nullable(
        spec, "   \n  ", [], framework_instructions=(_SAMPLE_FRAMEWORK_INSTRUCTION,)
    )
    assert result == (f"{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\n{_SAMPLE_FRAMEWORK_INSTRUCTION}")


def test_build_instructions_nullable_authored_present() -> None:
    """Author text present → fully composed authored + framework string."""
    spec = _spec("Agent prompt")
    result = build_instructions_nullable(
        spec, "Request prompt", [], framework_instructions=("Framework prompt",)
    )
    assert result == (
        f"Agent prompt\n\nRequest prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\nFramework prompt"
    )


def test_build_instructions_nullable_framework_only_omits_fallback() -> None:
    """Framework-only text must never carry the fabricated fallback fused onto it.

    Regression: naively comparing ``build_instructions()``'s output against
    the fallback literal misses this exact case, because
    ``build_instructions`` seeds the fallback as ``base_instructions`` and
    then appends framework text on top of it regardless of whether ``parts``
    was empty — producing a mixed string that is neither the bare literal
    nor framework-text-alone.
    """
    spec = _spec(None)
    result = build_instructions_nullable(
        spec, None, [], framework_instructions=(_SAMPLE_FRAMEWORK_INSTRUCTION,)
    )
    assert result == (f"{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\n{_SAMPLE_FRAMEWORK_INSTRUCTION}")
    assert "You are a helpful assistant." not in (result or "")

    # The comparison this helper replaces would have misclassified the
    # framework-only case: build_instructions()'s actual output IS fused
    # with the fallback literal, confirming the unsafe-comparison rationale.
    fused = build_instructions(
        spec, None, [], framework_instructions=(_SAMPLE_FRAMEWORK_INSTRUCTION,)
    )
    assert fused.startswith("You are a helpful assistant.")
    assert _SAMPLE_FRAMEWORK_INSTRUCTION in fused


@pytest.mark.parametrize(
    ("agents", "spawn", "builtins"),
    [(("researcher",), False, ()), ((), True, ()), ((), False, ("web_fetch",))],
)
def test_subagent_wake_instruction_added_for_dispatching_agents(
    agents: tuple[str, ...], spawn: bool, builtins: tuple[str, ...]
) -> None:
    """
    An agent that can dispatch sub-agents is told what a wake notice is.

    The gate mirrors ``sys_session_send`` registration (declared sub-agents or
    ``spawn: true``) plus the ``web_fetch`` builtin, whose researcher dispatch
    wakes the parent the same way. The announcement lands after the authored
    text and before per-turn framework instructions, and on its own it never
    drags in the fabricated fallback.
    """
    dispatching = _spec("Agent prompt", agents=agents, spawn=spawn, builtins=builtins)
    result = build_instructions(dispatching, None, [], framework_instructions=("Turn note",))
    assert result == (
        f"Agent prompt\n\n{SUBAGENT_WAKE_NOTICE_INSTRUCTION}\n\n"
        f"{_DEFAULT_FRAMEWORK_INSTRUCTIONS}\n\nTurn note"
    )

    unauthored = _spec(None, agents=agents, spawn=spawn, builtins=builtins)
    assert build_instructions_nullable(unauthored, None, []) == (
        f"{SUBAGENT_WAKE_NOTICE_INSTRUCTION}\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}"
    )


def test_every_agent_guidance_included_for_every_agent() -> None:
    """
    Every agent's composed prompt carries the embedded-browser and item-label guidance.

    The ``browser_*`` tools are auto-registered for every agent without a
    spec gate (``ToolManager._register_browser_tools``); a tool description
    alone loses to a model's native web tooling, so the system prompt must
    carry the preference for any spec — authored or not. Every transcript
    renders item-label chips, so the labelling guidance applies equally.
    """
    authored = _spec("Agent prompt")
    assert build_instructions(authored, None, []) == (
        f"Agent prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}"
    )


def test_embedded_browser_guidance_names_registered_tools() -> None:
    """
    The guidance must track the canonical registered browser tool names, so
    a tool rename cannot silently orphan the prompt text.
    """
    from omnigent.tools.builtins.browser import BROWSER_TOOL_NAMES

    for name in sorted(BROWSER_TOOL_NAMES):
        assert name in EMBEDDED_BROWSER_PRIORITY_INSTRUCTION


@pytest.mark.parametrize("pending", [None, 1, 2], ids=["count-free", "singular", "plural"])
def test_subagent_wake_notice_shape_matches_runner_notice(pending: int | None) -> None:
    """
    The announced shape must track the notice the runner actually posts.
    """
    expected = SUBAGENT_WAKE_NOTICE_SHAPE.replace("<agent>/<title>", "researcher/auth").replace(
        "<status>", "completed"
    )
    # Production uses no count; retain full-shape coverage for counted compatibility notices.
    if pending is not None:
        noun = "result" if pending == 1 else "results"
        expected = expected.replace("— results waiting", f"— {pending} {noun} waiting")
    notice = _format_subagent_wake_notice(
        agent="researcher", title="auth", status="completed", pending=pending
    )
    assert notice == expected


def test_raw_author_instructions_verbatim_and_none() -> None:
    present = cast(AgentSpec, SimpleNamespace(instructions="  Keep this exact.  "))
    assert raw_author_instructions(present) == "  Keep this exact.  "

    absent = cast(AgentSpec, SimpleNamespace(instructions=None))
    assert raw_author_instructions(absent) is None

    whitespace_only = cast(AgentSpec, SimpleNamespace(instructions="   \n  "))
    assert raw_author_instructions(whitespace_only) is None


# ─── ``tool_groups.browser: false`` drops the browser guidance ────


def test_browser_guidance_omitted_when_browser_group_disabled() -> None:
    """
    With the ``browser_*`` tools unregistered, the prompt must not steer
    the model toward them; workspace-image guidance still applies.
    """
    spec = _spec("You are a helpful assistant.", browser=False)
    assert build_instructions_nullable(spec, None, []) == (
        f"You are a helpful assistant.\n\n{_STABLE_GUIDANCE}"
    )
    assert build_instructions_nullable(_spec(None, browser=False), None, []) == _STABLE_GUIDANCE


def test_browser_group_disabled_keeps_wake_notice_for_spawning_agent() -> None:
    """Only the browser guidance follows the browser gate; the sub-agent
    wake notice still rides its own dispatch gate."""
    spec = _spec(None, spawn=True, browser=False)
    result = build_instructions_nullable(spec, None, [])
    assert result == f"{SUBAGENT_WAKE_NOTICE_INSTRUCTION}\n\n{_STABLE_GUIDANCE}"
    assert EMBEDDED_BROWSER_PRIORITY_INSTRUCTION not in result


def test_native_startup_instructions_keep_only_stable_guidance() -> None:
    """Native startup preserves author text, then image and item-label guidance only."""
    spec = _spec("  Follow the user's directions.  ", spawn=True)
    result = build_native_startup_instructions(spec)
    assert result == f"{spec.instructions}\n\n{_STABLE_GUIDANCE}"
    assert EMBEDDED_BROWSER_PRIORITY_INSTRUCTION not in result
    assert SUBAGENT_WAKE_NOTICE_INSTRUCTION not in result
    assert build_native_startup_instructions(None) == _STABLE_GUIDANCE


@pytest.mark.parametrize(
    ("harness", "delivery", "text"),
    [
        (
            "openai-agents",
            InstructionDelivery.COMPOSED_PER_TURN,
            f"Agent prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}",
        ),
        (
            "claude-sdk",
            InstructionDelivery.COMPOSED_SESSION_SNAPSHOT,
            f"Agent prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}",
        ),
        (
            "cursor",
            InstructionDelivery.FIRST_USER_PREFIX,
            f"Agent prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}",
        ),
        (
            "claude-native",
            InstructionDelivery.AGENT_STARTUP_ADDITIVE,
            f"Agent prompt\n\n{_STABLE_GUIDANCE}",
        ),
        ("cursor-native", InstructionDelivery.NOT_DELIVERED, None),
        # An in-process harness that declares no mode is still handed the instructions.
        (
            "agents_sdk",
            InstructionDelivery.UNKNOWN,
            f"Agent prompt\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}",
        ),
    ],
)
def test_delivered_instructions_follow_the_harness_delivery_mode(
    harness: str | None, delivery: InstructionDelivery, text: str | None
) -> None:
    delivered = compose_delivered_instructions(_spec("Agent prompt"), harness)

    assert (delivered.delivery, delivered.text, delivered.skill_listing) == (delivery, text, None)


def test_delivered_instructions_are_absent_for_an_undeclared_native_harness(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A terminal harness with no declared channel is not assumed to receive any."""
    monkeypatch.setattr(
        "omnigent.runtime.prompt.is_native_harness", lambda harness: harness == "new-native"
    )

    delivered = compose_delivered_instructions(_spec("Agent prompt"), "new-native")

    assert (delivered.delivery, delivered.text) == (InstructionDelivery.UNKNOWN, None)


def test_delivered_instructions_gate_the_fallback_line_per_harness() -> None:
    """A gated harness gets nothing fabricated; the others get the fallback seed."""
    spec = _spec(None)

    assert compose_delivered_instructions(spec, "opencode-native").text == (
        _DEFAULT_FRAMEWORK_INSTRUCTIONS
    )
    assert compose_delivered_instructions(spec, "hermes").text == _DEFAULT_FRAMEWORK_INSTRUCTIONS
    assert compose_delivered_instructions(spec, "openai-agents").text == (
        f"You are a helpful assistant.\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}"
    )


def test_delivered_instructions_report_the_skill_listing_only_when_injected() -> None:
    spec = _spec("Agent prompt")
    spec.skills = [SkillSpec(name="triage", description="Sort issues.", content="body")]
    load_skill = [{"type": "function", "function": {"name": "load_skill"}}]
    listing = "Available skills (use the load_skill tool to load one):\n- triage: Sort issues."

    # The runner composes without tool schemas, so the prompt names no skills.
    assert compose_delivered_instructions(spec, "openai-agents").skill_listing is None
    injected = compose_delivered_instructions(
        spec, "openai-agents", per_request_instructions="Request prompt", tool_schemas=load_skill
    )
    assert injected.skill_listing == listing
    assert injected.text == (
        f"Agent prompt\n\nRequest prompt\n\n{listing}\n\n{_DEFAULT_FRAMEWORK_INSTRUCTIONS}"
    )
    # A startup channel carries no listing whatever the turn's tools.
    startup = compose_delivered_instructions(spec, "claude-native", tool_schemas=load_skill)
    assert startup.skill_listing is None


def test_link_rule_instructions_name_each_enabled_syntax() -> None:
    """The chat-links instruction lists only enabled rules, and none means no text."""
    [instruction] = link_rule_instructions(DEFAULT_LINK_RULES)
    assert "`session:<session id>`" in instruction
    assert "ABC-123" not in instruction  # the Jira example is off by default
    assert "#123" not in instruction  # git wording waits for a git checkout
    assert "not inside code" in instruction
    assert link_rule_instructions(()) == []
    disabled = [replace(rule, enabled=False) for rule in DEFAULT_LINK_RULES]
    assert link_rule_instructions(disabled) == []
    assert link_rule_instructions(disabled, GitWorkspace("github", "github.com")) == []


def test_native_startup_instructions_carry_link_rules_last() -> None:
    """A native launch appends the chat-links instruction after the other framework text."""
    workspace = GitWorkspace("github", "github.com")
    text = build_native_startup_instructions(_spec("Agent prompt"), DEFAULT_LINK_RULES, workspace)
    assert text.startswith(f"Agent prompt\n\n{_STABLE_GUIDANCE}")
    assert text.endswith("\n\n".join(link_rule_instructions(DEFAULT_LINK_RULES, workspace)))


def test_build_instructions_takes_link_rules_as_framework_text() -> None:
    """SDK turns pass the per-turn chat-links instruction as framework text."""
    spec = _spec("Author.")
    [instruction] = link_rule_instructions(DEFAULT_LINK_RULES)
    assert build_instructions(spec, None, [], framework_instructions=[instruction]).endswith(
        instruction
    )


# ─── Issue and pull request wording follows the session's git checkout ────


def test_git_checkout_detected_from_any_directory_inside_it(tmp_path: Path) -> None:
    """A ``.git`` directory (main checkout) or file (linked worktree) at the
    workspace or any ancestor counts; a plain directory does not."""
    checkout = tmp_path / "checkout"
    (checkout / ".git").mkdir(parents=True)
    (checkout / "src" / "pkg").mkdir(parents=True)
    worktree = tmp_path / "worktree"
    worktree.mkdir()
    (worktree / ".git").write_text("gitdir: ../checkout/.git/worktrees/worktree\n")
    plain = tmp_path / "plain"
    plain.mkdir()

    assert is_git_checkout(checkout)
    assert is_git_checkout(checkout / "src" / "pkg")
    assert is_git_checkout(worktree)
    assert not is_git_checkout(plain)
    assert not is_git_checkout(tmp_path / "missing")


def _git_instruction(workspace: GitWorkspace | None, rules=DEFAULT_LINK_RULES) -> str | None:
    texts = [text for text in link_rule_instructions(rules, workspace) if "PR #123" in text]
    return texts[0] if texts else None


def test_git_wording_only_in_a_git_checkout() -> None:
    assert _git_instruction(None) is None
    instruction = _git_instruction(GitWorkspace("github", "github.com"))
    assert instruction is not None
    for form in ("issue #123", "PR #123", "owner/repo#123"):
        assert f"`{form}`" in instruction
    assert "!123" not in instruction


def test_git_wording_names_the_session_providers_own_notation() -> None:
    gitlab = _git_instruction(GitWorkspace("gitlab", "gitlab.com"))
    assert gitlab is not None and "`!123` for a merge request" in gitlab
    azure = _git_instruction(GitWorkspace("azure_devops", "dev.azure.com"))
    assert azure is not None and "`!123` for a pull request" in azure
    # A self-managed host the user listed counts even when no provider claims it.
    ours = LinkRule(name="Ours", kind=LinkRuleKind.GIT, provider="gitlab", host="git.example.com")
    listed = _git_instruction(GitWorkspace(None, "git.example.com"), (*DEFAULT_LINK_RULES, ours))
    assert listed is not None and "`!123`" in listed


def test_git_wording_without_a_session_repository_keeps_github_references() -> None:
    """With no repository (or an unknown host), only GitHub's qualified form links."""
    for workspace in (GitWorkspace(), GitWorkspace(None, "git.example.com")):
        instruction = _git_instruction(workspace)
        assert instruction is not None
        assert "`owner/repo#123`" in instruction and "!123" not in instruction
    only_azure = [
        replace(rule, enabled=rule.provider == "azure_devops") for rule in DEFAULT_LINK_RULES
    ]
    assert _git_instruction(GitWorkspace(), only_azure) is None
    azure = _git_instruction(GitWorkspace("azure_devops", "dev.azure.com"), only_azure)
    assert azure is not None and "owner/repo#123" not in azure


def test_item_label_examples_match_the_chat_label_shape() -> None:
    """Every example label must match the shape web/src/lib/itemLabels.ts renders as a chip."""
    # Bracketed text followed by "(" is a markdown link's text, which the chat skips too.
    examples = re.findall(r"\[[^\]]*\](?!\()", ITEM_LABEL_INSTRUCTION)
    assert examples
    for example in examples:
        assert re.fullmatch(r"\[[A-Z]{1,3}\d{1,3}\]", example)


def test_item_label_instruction_shows_a_bold_title_after_the_label() -> None:
    """The example puts a bold title right after the label, which the chat UI lists items by."""
    assert re.search(r"\[[A-Z]{1,3}\d{1,3}\] \*\*[^*]+\*\* \S", ITEM_LABEL_INSTRUCTION)


def test_item_label_instruction_shows_how_to_pin_a_link() -> None:
    """A link label takes a bold title and a bare URL, which the chat's Links list reads."""
    assert re.search(r"\[L\d{1,3}\] \*\*[^*]+\*\* https://\S+", ITEM_LABEL_INSTRUCTION)
    # Other links are named by their markdown text, which the Links list shows.
    assert re.search(r"\[Descriptive name\]\(https://\S+\)", ITEM_LABEL_INSTRUCTION)


def test_stored_items_guidance_follows_the_open_items_tool_group() -> None:
    """Agents with the open items tools get one block for them in place of text labels."""
    spec = _spec("Agent prompt", open_items=True)
    sdk = build_instructions_nullable(spec, None, [])
    assert sdk.endswith(f"\n\n{OPEN_ITEMS_INSTRUCTION}")
    assert ITEM_LABEL_INSTRUCTION not in sdk
    assert build_native_startup_instructions(spec) == (
        f"Agent prompt\n\n{WORKSPACE_IMAGE_INSTRUCTION}\n\n{OPEN_ITEMS_INSTRUCTION}"
    )
    for without_tools in (_spec("Agent prompt"), None):
        startup = build_native_startup_instructions(without_tools)
        assert startup.endswith(f"\n\n{ITEM_LABEL_INSTRUCTION}")
        assert OPEN_ITEMS_INSTRUCTION not in startup
    assert build_instructions_nullable(_spec("Agent prompt"), None, []).endswith(
        f"\n\n{ITEM_LABEL_INSTRUCTION}"
    )


@pytest.mark.parametrize("open_items", [True, False])
def test_open_items_off_on_the_server_leaves_out_every_item_block(open_items: bool) -> None:
    """A spec the runner cleared for a server with open items off gets neither block."""
    spec = _spec("Agent prompt", open_items=open_items, item_guidance=False)
    for text in (
        build_instructions_nullable(spec, None, []),
        build_instructions(spec, None, []),
        build_native_startup_instructions(spec),
    ):
        assert ITEM_LABEL_INSTRUCTION not in text
        assert OPEN_ITEMS_INSTRUCTION not in text
        assert text.endswith(f"\n\n{WORKSPACE_IMAGE_INSTRUCTION}")
    assert build_native_startup_instructions(spec) == (
        f"Agent prompt\n\n{WORKSPACE_IMAGE_INSTRUCTION}"
    )


def test_open_items_off_in_this_process_leaves_out_every_item_block(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A launch without a server snapshot (no spec, a CLI wrapper) reads OMNIGENT_FEATURES."""
    monkeypatch.setenv("OMNIGENT_FEATURES", "usage_page,-open_items")
    assert build_native_startup_instructions(None) == WORKSPACE_IMAGE_INSTRUCTION
    for spec in (_spec("Agent prompt", open_items=True), _spec("Agent prompt")):
        assert build_native_startup_instructions(spec) == (
            f"Agent prompt\n\n{WORKSPACE_IMAGE_INSTRUCTION}"
        )
        assert ITEM_LABEL_INSTRUCTION not in build_instructions(spec, None, [])
        assert OPEN_ITEMS_INSTRUCTION not in build_instructions(spec, None, [])
    monkeypatch.setenv("OMNIGENT_FEATURES", "open_items")
    assert build_native_startup_instructions(None) == _STABLE_GUIDANCE


def test_stored_items_guidance_names_the_tools_and_never_strikes_labels() -> None:
    """The block names every tool, keeps user-closed items closed, and has no chat-only path."""
    for name in ("sys_open_items_raise", "sys_open_items_update", "sys_open_items_list"):
        assert name in OPEN_ITEMS_INSTRUCTION
    assert '"(closed by me)"' in OPEN_ITEMS_INSTRUCTION
    assert "~~" not in OPEN_ITEMS_INSTRUCTION
    assert "in chat only" not in OPEN_ITEMS_INSTRUCTION
    assert re.search(r"\[[A-Z]\d{1,3}\] \*\*[^*]+\*\* \S", OPEN_ITEMS_INSTRUCTION)

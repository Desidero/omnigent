"""Display names and picker order for Databricks-served model ids.

A workspace names its models by service id (``system.ai.meta-llama-3-3-70b-instruct``)
or, for its own serving endpoints, by endpoint name. A picker that lists them
shows a readable name and puts the frontier families first, then the open
models grouped by family, newest first within each family.
"""

from __future__ import annotations

import re

from omnigent.models.databricks_model_discovery import (
    _bare_model_id,
    _claude_family_of,
    _natural_model_key,
)

_SYSTEM_PREFIXES: tuple[str, ...] = ("system.ai.", "databricks-")
_LONG_CONTEXT_MARKER = "[1m]"

#: Frontier families first, in this order; then open families by name.
_FRONTIER_FAMILIES: tuple[str, ...] = ("Claude", "GPT", "Gemini")
#: Claude tiers in the order a picker offers them (the default precedence).
_CLAUDE_TIER_ORDER: tuple[str, ...] = ("opus", "sonnet", "haiku", "fable")
#: Prefix → family for ids that are not Claude, GPT or Gemini.
_OPEN_FAMILY_PREFIXES: tuple[tuple[str, str], ...] = (
    ("gpt-oss", "GPT-OSS"),
    ("meta-llama", "Llama"),
    ("llama", "Llama"),
    ("qwen", "Qwen"),
    ("gemma", "Gemma"),
    ("deepseek", "DeepSeek"),
    ("kimi", "Kimi"),
    ("glm", "GLM"),
    ("mistral", "Mistral"),
    ("mixtral", "Mistral"),
    ("codestral", "Mistral"),
)
#: Family shown for a workspace's own serving endpoints, listed last.
CUSTOM_ENDPOINT_FAMILY = "Serving endpoints"
_OTHER_FAMILY = "Other"

_WORD_SPELLINGS: dict[str, str] = {
    "gpt": "GPT",
    "oss": "OSS",
    "glm": "GLM",
    "deepseek": "DeepSeek",
    "dbrx": "DBRX",
    "moe": "MoE",
}
_SIZE_RE = re.compile(r"^\d+(?:\.\d+)?[bmk]$")
_CODE_RE = re.compile(r"^[a-z]\d+[a-z]?\d*$")
_SHORT_NUMBER_RE = re.compile(r"^\d{1,3}$")


def is_databricks_served_id(model_id: str) -> bool:
    """Whether *model_id* names a Databricks-hosted model rather than an endpoint.

    :param model_id: A model id, e.g. ``"system.ai.gemma-3-12b"``.
    :returns: ``True`` for the ``system.ai.`` and ``databricks-`` spellings.
    """
    return model_id.lower().startswith(_SYSTEM_PREFIXES)


def databricks_model_family(model_id: str) -> str:
    """The family a picker groups *model_id* under.

    :param model_id: A model id, e.g. ``"system.ai.meta-llama-3-3-70b-instruct"``.
    :returns: The family label, e.g. ``"Llama"``; a workspace's own serving
        endpoint is :data:`CUSTOM_ENDPOINT_FAMILY`.
    """
    if not is_databricks_served_id(model_id):
        return CUSTOM_ENDPOINT_FAMILY
    bare = _bare_model_id(model_id).removesuffix(_LONG_CONTEXT_MARKER)
    if "claude" in bare:
        return "Claude"
    for prefix, family in _OPEN_FAMILY_PREFIXES:
        if bare.startswith(prefix):
            return family
    if bare.startswith(("gpt", "codex")):
        return "GPT"
    if bare.startswith("gemini"):
        return "Gemini"
    return _OTHER_FAMILY


def databricks_model_display_name(model_id: str) -> str:
    """A readable name for a Databricks-served model id.

    ``system.ai.meta-llama-3-3-70b-instruct`` reads "Meta Llama 3.3 70B
    Instruct", ``system.ai.gpt-5-6-sol`` "GPT-5.6 Sol" and a ``[1m]`` launch
    spelling gains "(1M context)". A workspace's own endpoint keeps its name.

    :param model_id: A model id or endpoint name.
    :returns: The display name.
    """
    if not is_databricks_served_id(model_id):
        return model_id
    long_context = model_id.lower().endswith(_LONG_CONTEXT_MARKER)
    bare = _bare_model_id(model_id).removesuffix(_LONG_CONTEXT_MARKER)
    words: list[str] = []
    previous = ""
    for token in (part for part in bare.split("-") if part):
        if _SHORT_NUMBER_RE.match(token) and previous and previous[-1].isdigit():
            # A version run: "5-5" reads "5.5", "k2-7" reads "K2.7".
            words[-1] = f"{words[-1]}.{token}"
        elif _SIZE_RE.match(token) or _CODE_RE.match(token):
            words.append(token.upper())
        else:
            words.append(_WORD_SPELLINGS.get(token, token[:1].upper() + token[1:]))
        previous = token
    if len(words) > 1 and words[0] == "GPT" and words[1][:1].isdigit():
        words[:2] = [f"GPT-{words[1]}"]
    name = " ".join(words) or model_id
    return f"{name} (1M context)" if long_context else name


def _claude_tier_rank(model_id: str) -> int:
    tier = _claude_family_of(model_id, marker="claude-")
    return (
        _CLAUDE_TIER_ORDER.index(tier) if tier in _CLAUDE_TIER_ORDER else len(_CLAUDE_TIER_ORDER)
    )


def databricks_model_sort_key(model_id: str) -> tuple[object, ...]:
    """Sort key: frontier families first, then open families by name, newest first.

    Claude orders by tier (Opus, Sonnet, Haiku, Fable) before version. A
    workspace's own serving endpoints come last, by name.

    :param model_id: A model id or endpoint name.
    :returns: A key for ``sorted``.
    """
    family = databricks_model_family(model_id)
    if family in _FRONTIER_FAMILIES:
        group: tuple[int, str] = (0, f"{_FRONTIER_FAMILIES.index(family)}")
    elif family == CUSTOM_ENDPOINT_FAMILY:
        return ((3, ""), 0, model_id.lower())
    elif family == _OTHER_FAMILY:
        group = (2, "")
    else:
        group = (1, family.lower())
    tier = _claude_tier_rank(model_id) if family == "Claude" else 0
    # "meta-llama-3-3" and "llama-4" compare as one family's versions.
    bare = _bare_model_id(model_id).removesuffix(_LONG_CONTEXT_MARKER).removeprefix("meta-")
    version = _natural_model_key(bare)
    # Newest first: negate each numeric part, keep words ascending.
    newest_first = tuple(
        (kind, -value) if isinstance(value, int) else (kind, value) for kind, value in version
    )
    return (group, tier, newest_first, model_id.endswith(_LONG_CONTEXT_MARKER))


def sorted_databricks_model_ids(model_ids: list[str]) -> list[str]:
    """Order ids for a picker with :func:`databricks_model_sort_key`."""
    return sorted(model_ids, key=databricks_model_sort_key)

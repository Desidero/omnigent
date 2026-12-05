"""Hide the open items tools from runners whose server cannot store them."""

from __future__ import annotations

import logging
from dataclasses import replace

from omnigent.server.feature_flags import Feature, FeatureFlags, resolve_feature_flags
from omnigent.spec.types import AgentSpec

_logger = logging.getLogger(__name__)

# Sent on the runner's bundle download. A missing header means "no open items":
# servers that predate it have no /v1/sessions/{id}/open-items routes.
OPEN_ITEMS_HEADER = "X-Omnigent-Open-Items"
# The header's value from a server with the ``open_items`` feature off: no tools
# and no item guidance at all. Older runners read it as "0" and keep text labels.
OPEN_ITEMS_OFF = "off"


def without_open_items_tools(spec: AgentSpec) -> AgentSpec:
    """Return *spec* and its sub-agents with the open items tool group off."""
    return replace(
        spec,
        tool_groups=replace(spec.tool_groups, open_items=False),
        sub_agents=[without_open_items_tools(child) for child in spec.sub_agents],
    )


def without_open_items(spec: AgentSpec) -> AgentSpec:
    """Return *spec* and its sub-agents with no open items tools and no item guidance."""
    return replace(
        spec,
        tool_groups=replace(spec.tool_groups, open_items=False),
        item_guidance=False,
        sub_agents=[without_open_items(child) for child in spec.sub_agents],
    )


def open_items_enabled(flags: FeatureFlags | None = None) -> bool:
    """Whether the ``open_items`` feature is on: in *flags*, else in this process's env.

    A process without a snapshot (the runner, a CLI launch) reads ``OMNIGENT_FEATURES``
    itself; a value it cannot parse leaves the feature at its default, on.
    """
    if flags is not None:
        return flags.enabled(Feature.OPEN_ITEMS)
    try:
        return resolve_feature_flags().enabled(Feature.OPEN_ITEMS)
    except ValueError:
        _logger.warning("Could not read OMNIGENT_FEATURES; keeping open items on", exc_info=True)
        return True

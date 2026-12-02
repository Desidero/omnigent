"""Import-light home for the routing-settings value object.

The runner's session-init path builds default
:class:`~omnigent.runtime.caps.RuntimeCaps` on the event loop, and its
``routing_settings`` default needs only this type and its plain defaults.
Importing it from :mod:`omnigent.server.smart_routing` would transitively
pull ``omnigent.db`` (SQLAlchemy) into every runner process — including
deployments that never enable smart routing — so the dataclass and the
constants its defaults reference live here, and smart_routing re-exports
them for its existing importers.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from omnigent.util.reasoning_effort import ModelEffortCaps

DEFAULT_ROUTER_NAME = "task_v1"

# Catalog ids carry these prefixes; the router keys ids bare. A deployment with
# different ones sets ``routing.model_prefix``. Kept in sync with
# ``claude_model_vocabulary._CATALOG_PREFIXES``, which the hook path uses
# because it cannot read server config.
# The prefix a gateway model ROUTE carries (as opposed to a serving endpoint's
# ``databricks-`` prefix); also how a servable alias is spelled.
_MODEL_ROUTE_PREFIX = "system.ai."
MODEL_ID_PREFIXES: tuple[str, ...] = ("databricks-", _MODEL_ROUTE_PREFIX)

#: ``routing.explicit_model`` values. Under ``honor`` (the default) a model or
#: harness a spawn names explicitly wins over Smart Routing, which still picks
#: the model of a spawn that names none; ``route`` lets Smart Routing replace it.
EXPLICIT_MODEL_HONOR = "honor"
EXPLICIT_MODEL_ROUTE = "route"
EXPLICIT_MODEL_POLICIES = (EXPLICIT_MODEL_HONOR, EXPLICIT_MODEL_ROUTE)


@dataclass(frozen=True)
class RoutingSettings:
    """Deployment routing knobs, parsed from the server ``routing:`` block.

    Hung on :attr:`~omnigent.runtime.caps.RuntimeCaps.routing_settings` so
    every consumer reads one value object instead of re-parsing config.

    The four table fields carry facts probed against ONE gateway's catalog. They
    are overridable so a managed deployment fronting a different menu configures
    it instead of forking this module; ``None`` on any of them keeps the
    constant defined in :mod:`omnigent.server.smart_routing`, which stays the
    single definition of the default.

    :param router_name: Router strategy to invoke, e.g. ``"task_v1"``.
    :param selection_model: Model the router should use for its own
        extraction call, sent as ``route_selector.config.model``. ``None``
        leaves the router's frozen default in place — which a workspace may
        not serve, making every ``routes:select`` 404 until one is pinned.
    :param model_prefixes: Prefixes this deployment's catalog attaches to
        model ids that the router keys bare; see :data:`MODEL_ID_PREFIXES`.
    :param menus: Scenario key (``cc`` / ``codex`` / ``both``) → the full arm
        menu the router requires when that scenario is inferred. ``None`` uses
        :data:`omnigent.server.smart_routing.TASK_V1_MENUS` for ``task_v1``
        and no menu for any other router.
    :param servable_aliases: Bare model id → the exact id this gateway serves
        it as, for models whose catalog spelling is not the served one.
        ``None`` uses :data:`omnigent.server.smart_routing._SERVABLE_ALIASES`.
    :param current_generation_models: Harness family → the router's own current
        arms, offered as candidates so a routed arm resolves to its own
        endpoint. ``None`` uses
        :data:`omnigent.server.smart_routing._CURRENT_GENERATION_MODELS`.
    :param model_effort_caps: Per-model reasoning-effort ceilings this
        gateway imposes. ``None`` uses
        :data:`~omnigent.util.reasoning_effort.DEFAULT_MODEL_EFFORT_CAPS`. The
        provider ladders themselves are not configurable — they are the wire
        APIs' own vocabularies, not a deployment fact.
    :param explicit_model: What happens to a model or harness a spawn names
        while sub-agent routing is on: :data:`EXPLICIT_MODEL_HONOR` runs it as
        asked, :data:`EXPLICIT_MODEL_ROUTE` lets Smart Routing replace it.
    """

    router_name: str = DEFAULT_ROUTER_NAME
    selection_model: str | None = None
    model_prefixes: tuple[str, ...] = MODEL_ID_PREFIXES
    menus: Mapping[str, Sequence[str]] | None = None
    servable_aliases: Mapping[str, str] | None = None
    current_generation_models: Mapping[str, Sequence[str]] | None = None
    model_effort_caps: ModelEffortCaps | None = None
    explicit_model: str = EXPLICIT_MODEL_HONOR

"""Which Databricks-served models each harness can run, spelled as it launches them.

A host whose owner connected Databricks reaches the workspace's model serving
as that owner. Before such a host exists, New Chat can still list the models a
harness will be able to run there, if each row's id is the exact value the
harness's own picker reports once the session runs; then a pick made in New
Chat needs no translation. This module builds those rows from the owner's
workspace listings.

* ``claude-native``: the model each Claude Code alias (Opus, Sonnet, Haiku)
  is pinned to, in its launch spelling (``system.ai.claude-opus-5-5[1m]``
  where Claude Code serves 1M). Fable is opt-in per host, so it is left out.
* ``claude-sdk``: every served Claude model (``system.ai.claude-opus-5-5``).
* ``codex-native``: the rows Codex's own ``model/list`` reports that the
  workspace serves, as Codex spells them (``gpt-5.6-sol``) and in its order.
  Without a Codex to ask, :class:`NoHarnessCatalog` carries what the
  workspace serves instead.
* ``pi-native``: every chat model Pi can drive, frontier and open, by Pi's
  provider-qualified id (``omnigent-mlflow/system.ai.gemma-3-12b``), from the
  listing a Pi launch renders.

Other harnesses have no route to the workspace from such a host without their
own configuration, so they get no rows (``None``) and keep their ordinary
picker.
"""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING

from omnigent.harness_aliases import canonicalize_harness
from omnigent.models.databricks_model_labels import (
    databricks_model_display_name,
    sorted_databricks_model_ids,
)

if TYPE_CHECKING:
    import httpx

_logger = logging.getLogger(__name__)

#: Claude Code aliases a Databricks launch always pins, when the workspace
#: serves the family. Fable's alias is pinned only on hosts that opted in.
_CLAUDE_CODE_PINNED_FAMILIES: tuple[str, ...] = ("opus", "sonnet", "haiku")

#: Harnesses :func:`databricks_harness_model_options` lists models for.
LISTED_HARNESSES: frozenset[str] = frozenset(
    {"claude-native", "claude-sdk", "codex-native", "pi-native"}
)


class NoServableModels(Exception):
    """The workspace answered and serves no model the harness can run.

    :param message: User-facing reason, e.g. ``"This workspace serves no Claude
        models to your account."``.
    """


class NoHarnessCatalog(Exception):
    """The workspace serves the harness, but no picker here says which rows it offers.

    Codex's picker lists only Codex's own catalog, so without a Codex on this
    server no row is certain.

    :param served: The workspace's served model ids for the harness, e.g.
        ``["databricks-gpt-5-6-sol"]``.
    """

    def __init__(self, served: list[str]) -> None:
        super().__init__("The harness's own model catalog is unavailable on this server.")
        self.served = tuple(served)


def _rows(model_ids: list[str]) -> list[dict[str, object]]:
    return [
        {"id": model_id, "model": model_id, "displayName": databricks_model_display_name(model_id)}
        for model_id in model_ids
    ]


def _claude_rows(
    workspace_url: str,
    token: str,
    *,
    native: bool,
    transport: httpx.BaseTransport | None,
) -> list[dict[str, object]]:
    from omnigent.models.claude_model_vocabulary import model_id_with_1m_marker
    from omnigent.models.databricks_model_discovery import discover_databricks_claude_catalog

    catalog = discover_databricks_claude_catalog(workspace_url, token, transport=transport)
    if not catalog.model_ids:
        raise NoServableModels("This workspace serves no Claude models to your account.")
    if not native:
        return _rows(sorted_databricks_model_ids(list(catalog.model_ids)))
    # Claude Code's picker offers its alias pins; a gateway launch adds the 1M
    # marker the model supports.
    pinned = [
        model_id_with_1m_marker(catalog.families[family])
        for family in _CLAUDE_CODE_PINNED_FAMILIES
        if family in catalog.families
    ]
    return _rows(sorted_databricks_model_ids(pinned))


def _codex_picker_rows() -> list[dict[str, object]]:
    """Rows the installed Codex's ``model/list`` reports, or ``[]`` when it cannot run.

    The sandbox runs the Codex this server ships, so these are the rows its
    picker will report there, before any workspace filtering.
    """
    from omnigent.harnesses.codex_native.app_server import discover_codex_model_options

    try:
        return asyncio.run(discover_codex_model_options())
    except Exception as exc:  # noqa: BLE001 - no Codex to ask means no listing.
        _logger.info("Codex's model catalog is unavailable: %s", type(exc).__name__)
        return []


def _codex_native_rows(
    workspace_url: str,
    token: str,
    *,
    transport: httpx.BaseTransport | None,
) -> list[dict[str, object]]:
    from omnigent.models.codex_model_vocabulary import comparable_model_id
    from omnigent.models.databricks_model_discovery import discover_databricks_codex_models

    served = discover_databricks_codex_models(workspace_url, token, transport=transport)
    if not served:
        raise NoServableModels("This workspace serves no Codex models to your account.")
    picker = _codex_picker_rows()
    if not picker:
        # Codex's picker lists only its own catalog; without it no row is certain.
        raise NoHarnessCatalog(list(served))
    served_ids = {comparable_model_id(model_id): model_id for model_id in served}
    rows: list[dict[str, object]] = []
    for option in picker:
        model = option.get("model") or option.get("id")
        if not isinstance(model, str) or comparable_model_id(model) not in served_ids:
            continue
        label = option.get("displayName")
        rows.append(
            {
                "id": option.get("id") or model,
                "model": model,
                "displayName": label
                if isinstance(label, str) and label
                else databricks_model_display_name(served_ids[comparable_model_id(model)]),
            }
        )
    return rows


def databricks_harness_model_options(
    harness: str,
    workspace_url: str,
    token: str,
    *,
    transport: httpx.BaseTransport | None = None,
) -> list[dict[str, object]] | None:
    """List the models *harness* can run with this owner's workspace access.

    :param harness: A harness id or alias, e.g. ``"pi-native"``.
    :param workspace_url: The owner's workspace origin, e.g.
        ``"https://workspace.example.com"``.
    :param token: The owner's workspace bearer token.
    :param transport: Optional httpx transport override for tests.
    :returns: Picker rows (``id``, ``model``, ``displayName``) in picker order,
        each one the harness's own picker reports in such a sandbox, or ``None``
        for a harness with no listing (see :data:`LISTED_HARNESSES`).
    :raises NoServableModels: When the listing answered and nothing it serves
        can run the harness.
    :raises NoHarnessCatalog: When the workspace serves the harness but this
        server has no picker of the harness's own to build its rows from.
    :raises httpx.HTTPError: When the workspace cannot be listed.
    :raises ValueError: When a listing is malformed.
    """
    canonical = canonicalize_harness(harness) or harness
    if canonical.startswith("native-"):
        canonical = f"{canonical.removeprefix('native-')}-native"
    if canonical in ("claude-native", "claude-sdk"):
        return _claude_rows(
            workspace_url, token, native=canonical == "claude-native", transport=transport
        )
    if canonical == "codex-native":
        return _codex_native_rows(workspace_url, token, transport=transport)
    if canonical == "pi-native":
        from omnigent.harnesses.pi_native.credentials import databricks_pi_model_options

        return databricks_pi_model_options(workspace_url, token, transport=transport)
    return None

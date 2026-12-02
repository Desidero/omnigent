"""New Chat model choices from a sandbox provider that lists its owner's models.

A launcher that acts as the session owner (``owner_credential_provider``) and
sets ``lists_owner_models`` can say which models that owner can run on a
harness before any sandbox exists. :func:`bind_owner_model_catalogs` turns it
into the provider's ``default_model_options`` hook, so ``GET /v1/info``
advertises ``default_models`` and New Chat lists the owner's real models
instead of the built-in aliases.

The catalog is advisory (see ``designs/MANAGED_SANDBOX_MODEL_SELECTION.md``):
a failed or slow listing leaves "Default" launchable, and only a listing that
is certain no model serves the harness blocks it.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Any

from omnigent.inference_config import normalize_inference_harness
from omnigent.onboarding.sandboxes.base import OwnerHarnessCatalogUnavailable
from omnigent.server.managed_hosts import NoReachableModels

if TYPE_CHECKING:
    from omnigent.onboarding.sandboxes.base import SandboxHostLauncher
    from omnigent.server.managed_hosts import ManagedSandboxDeployment

_logger = logging.getLogger(__name__)

#: How long one owner's listing for one harness is reused, in seconds. Matches
#: how long New Chat keeps a preview fresh.
CATALOG_TTL_S: float = 300.0
#: How long a request waits for a listing before answering without it. Below
#: the preview route's own timeout, so a stale listing can still be served, and
#: well inside the 15 seconds the host picker waits.
LISTING_BUDGET_S: float = 8.0
#: Most owner/harness listings kept at once; the oldest is dropped first.
_MAX_CACHED: int = 512


@dataclass(frozen=True)
class _Listing:
    """One settled listing: rows, a certain "no model serves this harness", or
    the workspace's served ids when the harness's own catalog is missing here."""

    at: float
    rows: tuple[dict[str, Any], ...] | None = ()
    unservable: str | None = None
    served_without_catalog: tuple[str, ...] | None = None

    def result(self) -> list[dict[str, Any]] | None:
        if self.unservable is not None:
            raise NoReachableModels(self.unservable)
        if self.served_without_catalog is not None:
            raise OwnerHarnessCatalogUnavailable(self.served_without_catalog)
        return None if self.rows is None else [dict(row) for row in self.rows]


class OwnerModelListingFailed(Exception):
    """The owner's listing failed; carries only the failure's type.

    Listing errors name the owner's workspace and connection, so they are not
    passed on to shared logs. The user sees the generic "unavailable" notice.
    """


class OwnerModelCatalog:
    """``default_model_options`` for a launcher that lists its owner's models.

    Each owner's listing per harness is cached for :data:`CATALOG_TTL_S`, and
    concurrent requests for the same one share a single listing. A request
    waits at most :data:`LISTING_BUDGET_S`; past it, or when the listing fails,
    it answers with the last rows it has, else raises so the preview reports
    the catalog unavailable and "Default" stays launchable. An expired "no
    model serves this harness" is not reused that way. A listing that
    finishes after its request gave up still fills the cache.

    :param launcher_factory: The provider's launcher factory.
    :param resolve_owner: ``resolve(user_id)`` returning the owner's connected
        credential payload, or ``None``; blocking, called from worker threads.
    :param ttl_s: Seconds a listing is reused.
    :param budget_s: Seconds a request waits for a listing.
    :param clock: Monotonic clock, for tests.
    """

    def __init__(
        self,
        launcher_factory: Callable[[], SandboxHostLauncher],
        resolve_owner: Callable[[str], Mapping[str, object] | None],
        *,
        ttl_s: float = CATALOG_TTL_S,
        budget_s: float = LISTING_BUDGET_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._launcher_factory = launcher_factory
        self._resolve_owner = resolve_owner
        self._ttl_s = ttl_s
        self._budget_s = budget_s
        self._clock = clock
        self._cache: OrderedDict[tuple[str, str], _Listing] = OrderedDict()
        self._inflight: dict[tuple[str, str], asyncio.Future[list[dict[str, Any]] | None]] = {}

    async def __call__(self, harness: str, user_id: str | None) -> list[dict[str, Any]] | None:
        """List the models *user_id* can run on *harness* in this provider's sandboxes.

        :param harness: The harness New Chat selected, e.g. ``"pi-native"``.
        :param user_id: The signed-in user; ``None`` lists nothing.
        :returns: Picker rows, possibly empty (advisory), or ``None`` when the
            provider lists nothing for this harness.
        :raises NoReachableModels: When the provider is certain no model serves
            the harness for this owner.
        :raises OwnerHarnessCatalogUnavailable: When the owner's workspace serves
            the harness but its rows cannot be built on this server.
        :raises OwnerModelListingFailed: When the listing failed and no earlier
            rows are cached; the caller reports the catalog unavailable.
        :raises TimeoutError: Same, when the listing is still running.
        """
        if not user_id:
            return []
        key = (user_id, normalize_inference_harness(harness))
        cached = self._cache.get(key)
        if cached is not None and self._clock() - cached.at < self._ttl_s:
            return cached.result()
        task = self._inflight.get(key)
        if task is None:
            task = asyncio.ensure_future(asyncio.to_thread(self._list, user_id, key[1]))
            self._inflight[key] = task
            task.add_done_callback(partial(self._settle, key))
        try:
            rows = await asyncio.wait_for(asyncio.shield(task), self._budget_s)
            return None if rows is None else [dict(row) for row in rows]
        except (NoReachableModels, OwnerHarnessCatalogUnavailable):
            raise
        except Exception as exc:
            # Only rows outlive a failed refresh; an expired "no models" must not
            # keep blocking launches through an outage.
            if cached is None or cached.unservable is not None:
                raise
            _logger.info(
                "Serving the last model listing for %s after %s",
                key[1],
                type(exc).__name__,
            )
            return cached.result()

    def _list(self, user_id: str, harness: str) -> list[dict[str, Any]] | None:
        from omnigent.onboarding.sandboxes.base import NoOwnerModels

        launcher = self._launcher_factory()
        launcher.bind_owner(user_id)
        launcher.bind_owner_credential(partial(self._resolve_owner, user_id))
        try:
            rows = launcher.owner_model_options(harness)
        except NoOwnerModels as exc:
            raise NoReachableModels(str(exc)) from None
        except OwnerHarnessCatalogUnavailable as exc:
            raise OwnerHarnessCatalogUnavailable(exc.served_models) from None
        except Exception as exc:  # noqa: BLE001 - re-raised without its workspace text.
            raise OwnerModelListingFailed(type(exc).__name__) from None
        return None if rows is None else [dict(row) for row in rows]

    def _settle(
        self, key: tuple[str, str], task: asyncio.Future[list[dict[str, Any]] | None]
    ) -> None:
        self._inflight.pop(key, None)
        if task.cancelled():
            return
        exc = task.exception()
        if exc is None:
            rows = task.result()
            listing = _Listing(at=self._clock(), rows=None if rows is None else tuple(rows))
        elif isinstance(exc, NoReachableModels):
            reason = exc.args[0] if exc.args and isinstance(exc.args[0], str) else ""
            listing = _Listing(at=self._clock(), unservable=reason)
        elif isinstance(exc, OwnerHarnessCatalogUnavailable):
            listing = _Listing(at=self._clock(), served_without_catalog=exc.served_models)
        else:
            _logger.info("Model listing for %s failed: %s", key[1], type(exc).__name__)
            return
        self._cache[key] = listing
        self._cache.move_to_end(key)
        while len(self._cache) > _MAX_CACHED:
            self._cache.popitem(last=False)


def bind_owner_model_catalogs(deployment: ManagedSandboxDeployment) -> ManagedSandboxDeployment:
    """Give each provider whose launcher lists its owner's models a default catalog.

    Applies to a provider config with no ``default_model_options`` of its own
    whose launcher sets ``lists_owner_models`` and acts as the owner through a
    connection the deployment can resolve. Call it after
    ``owner_credentials`` is filled in.

    :param deployment: The managed-sandbox deployment.
    :returns: The deployment, with those configs' hooks set.
    """
    configs = []
    changed = False
    for config in deployment.configs:
        launcher = config.launcher_factory() if config.managed_launch_supported else None
        # getattr: embedding deployments may inject duck-typed launchers.
        needed = getattr(launcher, "owner_credential_provider", None)
        resolver = deployment.owner_credentials.get(needed) if needed else None
        if (
            config.default_model_options is None
            and getattr(launcher, "lists_owner_models", False) is True
            and resolver is not None
        ):
            config = replace(
                config,
                default_model_options=OwnerModelCatalog(config.launcher_factory, resolver),
            )
            changed = True
        configs.append(config)
    return replace(deployment, configs=tuple(configs)) if changed else deployment

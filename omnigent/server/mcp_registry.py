"""Administrator-configured MCP services using the shared per-user credential store."""

from __future__ import annotations

import asyncio
import base64
import functools
import hashlib
import json
import logging
import math
import os
import re
import secrets
import ssl
import time
from builtins import ExceptionGroup
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import urlencode, urlsplit
from weakref import WeakValueDictionary

import httpx
import yaml
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import McpError
from pydantic import BaseModel, ConfigDict, Field, model_validator

from omnigent.entities import ProviderConnection
from omnigent.server.auth import RESERVED_USER_LOCAL
from omnigent.server.routes.connections_base import ConnectionError, ConnectStart
from omnigent.stores.credential_store.secret_cipher import SecretTooLargeError, build_secret_cipher
from omnigent.stores.credential_store.sqlalchemy_store import CredentialStore

if TYPE_CHECKING:
    from omnigent.inner.credential_proxy import DatabricksProfileTokenProvider

_logger = logging.getLogger(__name__)

# An interactive connection test gives up well before a service's timeout (60 s by default);
# agent tool calls keep the service's own timeout.
PROBE_TIMEOUT_S = 25
PROBE_CLOSE_TIMEOUT_S = 5


@functools.cache
def _bundled_tls_context() -> ssl.SSLContext:
    """The bundled CA store changes only with the package, so one context serves every client."""
    return httpx.create_ssl_context()


async def _tls_context() -> ssl.SSLContext:
    """A verifying context; an operator CA override is reread per client, off the event loop."""
    if os.environ.get("SSL_CERT_FILE") or os.environ.get("SSL_CERT_DIR"):
        return await asyncio.to_thread(httpx.create_ssl_context)
    return _bundled_tls_context()


class _UnansweredRequest(Exception):
    """The service acknowledged a JSON-RPC request with HTTP 202, so no answer will come."""

    def __init__(self, method: str) -> None:
        super().__init__(method)
        self.method = method


async def _reject_unanswered_request(response: httpx.Response) -> None:
    """Fail a request the service accepted with 202; the SDK would wait for it until timeout.

    Streamable HTTP answers a JSON-RPC request with JSON or an event stream; 202 only
    acknowledges notifications and responses.
    """
    if response.status_code != 202 or response.request.method != "POST":
        return
    try:
        message = json.loads(response.request.content)
    except (ValueError, httpx.RequestNotRead):
        return
    if isinstance(message, dict) and "id" in message and isinstance(message.get("method"), str):
        raise _UnansweredRequest(message["method"])


class McpUpstreamError(ConnectionError):
    """Credential-safe diagnosis of an upstream request failure."""

    def __init__(
        self,
        message: str,
        *,
        kind: str,
        status_code: int | None = None,
        rpc_code: int | None = None,
    ) -> None:
        super().__init__(message + " The operation was not retried.")
        self.kind = kind
        self.status_code = status_code
        self.rpc_code = rpc_code


class McpSignInRequired(ConnectionError):
    """The caller has no usable credential for the service and must sign in (again)."""


#: A caller's sign-in state for one service, as the catalog reports it.
McpAccountStatus = Literal["connected", "sign_in_required", "not_needed", "unavailable", "error"]

_PROVIDER_LABELS = {"github": "GitHub", "databricks": "Databricks"}

# Bounds the token refresh a status check may make, so one slow provider cannot stall the catalog.
_STATUS_CHECK_TIMEOUT_S = 15

_RPC_MESSAGE_LIMIT = 300
# Credential-shaped values a service might echo back in its error message.
_SECRET_IN_MESSAGE = re.compile(
    r"(?i)(\bbearer\s+|\b(?:access_token|refresh_token|id_token|client_secret|password)"
    r"[\"']?\s*[:=]\s*[\"']?|\bcode=)[^\s\"'&,;)}]+"
    r"|\beyJ[\w-]+\.[\w-]+\.[\w-]*"
    r"|[A-Za-z0-9_\-+/=]{40,}"
)
_AUTH_FAILURE = re.compile(
    r"(?i)invalid_grant|invalid_token|token exchange|unauthori[sz]ed|not authori[sz]ed"
    r"|access_denied|consent_required|login_required|interaction_required"
)


def _auth_hint(auth: str) -> str:
    """What the user can do when a service says it could not use their credential."""
    if auth == "none":
        return "Ask the server operator to check the service's own credentials."
    if auth in _PROVIDER_LABELS:
        return (
            "Authorize this connection with the service (sign in to "
            f"{_PROVIDER_LABELS[auth]} again if that sign-in lapsed), then try again."
        )
    return "Reconnect the account for this service, then try again."


def _rpc_message(message: str, credential: str | None) -> str:
    """A service's JSON-RPC error message, on one line, without credential-shaped values."""
    if credential:
        message = message.replace(credential, "[redacted]")
    text = " ".join(_SECRET_IN_MESSAGE.sub(_redact, message).split())
    if len(text) > _RPC_MESSAGE_LIMIT:
        text = text[: _RPC_MESSAGE_LIMIT - 1].rstrip() + "…"
    return text or "no message"


def _redact(match: re.Match[str]) -> str:
    return f"{match.group(1)}[redacted]" if match.group(1) else "[redacted]"


def _rpc_error(error: McpError, auth: str, credential: str | None) -> McpUpstreamError:
    code = error.error.code
    message = _rpc_message(error.error.message, credential).rstrip(".")
    detail = f"MCP service returned an error (JSON-RPC {code}): {message}."
    if _AUTH_FAILURE.search(error.error.message):
        detail = f"{detail} {_auth_hint(auth)}"
    return McpUpstreamError(detail, kind="rpc", rpc_code=code)


def _upstream_error(
    exc: Exception, auth: str = "none", credential: str | None = None
) -> McpUpstreamError:
    # MCP's task groups wrap HTTP failures, sometimes alongside closed-stream errors.
    errors = [exc]
    for error in errors:
        if isinstance(error, ExceptionGroup):
            errors.extend(error.exceptions)
    for error in errors:
        if isinstance(error, httpx.HTTPStatusError):
            status = error.response.status_code
            detail = {
                401: "MCP service rejected the credential (HTTP 401). Reconnect the account.",
                403: (
                    "MCP service denied access (HTTP 403). Check the account's scopes, app "
                    "permissions, and organization access; reconnect if the grant changes."
                ),
                429: "MCP service rate limit reached (HTTP 429). Wait before trying again.",
            }.get(
                status,
                f"MCP service returned HTTP {status}. "
                "Check service configuration and availability.",
            )
            return McpUpstreamError(detail, kind="http", status_code=status)
    for error in errors:
        if isinstance(error, McpError):
            return _rpc_error(error, auth, credential)
        if isinstance(error, _UnansweredRequest):
            return McpUpstreamError(
                f"MCP service accepted the {error.method[:64]} request (HTTP 202) but never "
                "answered it; completion is unknown. Try again; if it keeps happening, check "
                "the service.",
                kind="unanswered",
            )
    if any(isinstance(error, (TimeoutError, httpx.TimeoutException)) for error in errors):
        return McpUpstreamError("MCP request timed out; completion is unknown.", kind="timeout")
    if any(isinstance(error, httpx.RequestError) for error in errors):
        return McpUpstreamError(
            "MCP transport failed; completion is unknown. Check service connectivity.",
            kind="transport",
        )
    return McpUpstreamError(
        "MCP request failed. Ask the server operator to check diagnostics.", kind="unexpected"
    )


_TOOL_WILDCARD = "*"


def _tool_pattern_matches(pattern: str, tool: str) -> bool:
    """Whether *tool* is *pattern*, reading each ``*`` as any run of characters.

    Literal, anchored at both ends: no regular expression is built from the file.
    """
    first, *middle = pattern.split(_TOOL_WILDCARD)
    if not middle:
        return tool == pattern
    last = middle.pop()
    end = len(tool) - len(last)
    position = len(first)
    if position > end or not tool.startswith(first) or not tool.endswith(last):
        return False
    for part in middle:
        found = tool.find(part, position, end)
        if found < 0:
            return False
        position = found + len(part)
    return True


class OAuthConfig(BaseModel):
    """Explicit OAuth configuration for an approved MCP resource."""

    model_config = ConfigDict(extra="forbid")
    authorize_url: str
    token_url: str
    client_id: str
    client_secret_env: str | None = None
    scopes: list[str] = Field(default_factory=list)
    resource: str | None = None


class McpService(BaseModel):
    """A catalog entry. Only the server operator can choose upstream destinations."""

    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,39}$")
    title: str
    description: str = ""
    url: str
    auth: Literal["none", "bearer", "oauth", "github", "databricks", "databricks_profile"] = (
        "bearer"
    )
    oauth: OAuthConfig | None = None
    profile: str | None = Field(default=None, min_length=1)
    allowed_users: list[str] | None = None
    tools: list[str] = Field(min_length=1)
    allow_http: bool = False
    timeout: int = Field(default=60, ge=1, le=300)

    @model_validator(mode="after")
    def validate_service(self) -> McpService:
        if "__" in self.id:
            raise ValueError("MCP service ids cannot contain the tool namespace separator '__'")
        if (self.auth == "databricks_profile") != (self.profile is not None):
            raise ValueError("profile is required only for auth=databricks_profile")
        if (self.auth == "oauth") != (self.oauth is not None):
            raise ValueError("oauth configuration is required only for auth=oauth")
        urls = [self.url]
        if self.oauth:
            urls += [self.oauth.authorize_url, self.oauth.token_url]
        for url in urls:
            parsed = urlsplit(url)
            if (
                parsed.scheme not in ({"http", "https"} if self.allow_http else {"https"})
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.fragment
            ):
                raise ValueError(
                    "MCP/OAuth URLs require HTTPS (allow_http is for local development)"
                )
        for entry in self.tools:
            if _TOOL_WILDCARD not in entry:
                continue
            if entry == _TOOL_WILDCARD and len(self.tools) > 1:
                raise ValueError("tools: '*' allows every tool and must be the only entry")
            if _TOOL_WILDCARD * 2 in entry or any(c in entry for c in "?[]"):
                raise ValueError("tools patterns take single '*' wildcards only")
        return self

    def permits(self, user_id: str) -> bool:
        # The server's own Databricks identity serves only the server's single local user.
        if self.auth == "databricks_profile" and user_id != RESERVED_USER_LOCAL:
            return False
        return self.allowed_users is None or user_id in self.allowed_users

    @property
    def allows_every_tool(self) -> bool:
        return self.tools == [_TOOL_WILDCARD]

    def tool_matcher(self, selected: list[str] | None = None) -> Callable[[str], bool]:
        """Match tool names against the allowlist, optionally narrowed by the session's selection.

        Exact names are indexed once, so filtering a catalog stays linear in its size.
        """
        exact = {entry for entry in self.tools if _TOOL_WILDCARD not in entry}
        patterns = [entry for entry in self.tools if _TOOL_WILDCARD in entry]
        chosen = None if selected is None else set(selected)

        def matches(tool: str) -> bool:
            if chosen is not None and tool not in chosen:
                return False
            return tool in exact or any(_tool_pattern_matches(p, tool) for p in patterns)

        return matches

    def allows_tool(self, tool: str) -> bool:
        """Whether the administrator's allowlist admits the upstream tool named *tool*."""
        return self.tool_matcher()(tool)


class McpRegistryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    public_url: str | None = None
    services: list[McpService]

    @model_validator(mode="after")
    def validate_catalog(self) -> McpRegistryConfig:
        if len({s.id for s in self.services}) != len(self.services):
            raise ValueError("MCP service ids must be unique")
        from omnigent.mcp_selection import FACTORY_MCP_SERVICE

        if any(s.id == FACTORY_MCP_SERVICE for s in self.services):
            raise ValueError(f"MCP service id {FACTORY_MCP_SERVICE!r} is reserved")
        if any(s.oauth for s in self.services) and not self.public_url:
            raise ValueError("public_url is required for OAuth callbacks")
        if self.public_url:
            parsed = urlsplit(self.public_url)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
                or (parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1"})
            ):
                raise ValueError("public_url must be an HTTPS base URL (HTTP only on localhost)")
        return self

    @classmethod
    def from_env(cls) -> McpRegistryConfig | None:
        path = os.environ.get("OMNIGENT_MCP_REGISTRY")
        return cls.model_validate(yaml.safe_load(Path(path).read_text())) if path else None


class McpConnectionStore:
    """Typed facade sharing the existing encrypted connections table."""

    def __init__(self, store: CredentialStore, service_id: str) -> None:
        self._store = store
        self.provider = f"mcp:{service_id}"

    def get(self, user_id: str, *, with_tokens: bool = False) -> ProviderConnection | None:
        return self._store.get(user_id, self.provider, with_secret=with_tokens)

    def delete(self, user_id: str) -> bool:
        return self._store.delete(user_id, self.provider)


class McpRegistry:
    """Resolve credentials and execute approved catalog tools on the server."""

    def __init__(self, config: McpRegistryConfig, store: CredentialStore | None) -> None:
        self.config = config
        self.services = {service.id: service for service in config.services}
        self.store = store
        self._locks: WeakValueDictionary[tuple[int, str, str], asyncio.Lock] = (
            WeakValueDictionary()
        )
        self._token_lookups: set[asyncio.Future[Any]] = set()
        if any(s.auth in {"oauth", "bearer"} for s in config.services) and store is None:
            raise ValueError("MCP account connections require the existing KMS or Vault cipher")
        self._profile_tokens: dict[str, DatabricksProfileTokenProvider] = {}
        self._profile_mints: dict[str, asyncio.Future[str]] = {}
        _check_profile_services(config.services)
        self.state_secret = os.environ.get("OMNIGENT_MCP_OAUTH_STATE_SECRET", "")
        if any(s.oauth for s in config.services) and len(self.state_secret) < 32:
            raise ValueError(
                "Set OMNIGENT_MCP_OAUTH_STATE_SECRET to at least 32 random characters"
            )
        for s in config.services:
            if s.allows_every_tool:
                _logger.warning("MCP registry service %s allows every upstream tool", s.id)

    def service(self, service_id: str, user_id: str) -> McpService:
        service = self.services.get(service_id)
        if service is None or not service.permits(user_id):
            raise ConnectionError("MCP service is unavailable for this user")
        return service

    def connected(self, service: McpService, user_id: str, app_state: Any) -> bool:
        """Whether *user_id* has the account *service* needs; blocking store read."""
        if service.auth in {"github", "databricks"}:
            store = getattr(app_state, f"{service.auth}_store", None)
            return store is not None and store.get(user_id) is not None
        if service.auth in {"oauth", "bearer"}:
            return (
                self.store is not None and self.store.get(user_id, f"mcp:{service.id}") is not None
            )
        return service.auth in {"none", "databricks_profile"}

    def _stored_account(
        self, service: McpService, user_id: str, app_state: Any
    ) -> tuple[float | None, str | None] | None:
        """The stored account's access-token expiry and workspace, from metadata only.

        ``None`` when the caller has no stored account. Blocking store read; nothing is decrypted.
        """
        if service.auth in _PROVIDER_LABELS:
            connection = getattr(app_state, f"{service.auth}_store").get(user_id)
            if connection is None:
                return None
            return connection.token_expires_at, getattr(connection, "workspace_host", None)
        assert self.store is not None
        stored = self.store.get(user_id, f"mcp:{service.id}")
        if stored is None:
            return None
        expiry = stored.metadata.get("expires_at") if service.oauth else None
        return (float(expiry) if expiry is not None else None), None

    async def account_status(
        self, service: McpService, user_id: str, app_state: Any
    ) -> tuple[McpAccountStatus, str | None, str | None]:
        """The caller's sign-in state for *service*: ``(status, detail, workspace_host)``.

        Read from the stored account. One whose access token has expired is refreshed as a
        call would refresh it, so a lapsed sign-in reads as ``sign_in_required``. The MCP
        service itself is never contacted. ``workspace_host`` is the connected Databricks
        workspace, for signing in again.
        """
        if service.auth in {"none", "databricks_profile"}:
            return "not_needed", None, None
        label = _PROVIDER_LABELS.get(service.auth)
        if label and getattr(app_state, f"{service.auth}_store", None) is None:
            return "unavailable", f"{label} sign-in is not set up on this server.", None
        stored = await asyncio.to_thread(self._stored_account, service, user_id, app_state)
        if stored is None:
            return "sign_in_required", None, None
        expires_at, workspace_host = stored
        if expires_at is None or float(expires_at) > time.time():
            return "connected", None, workspace_host
        try:
            async with asyncio.timeout(_STATUS_CHECK_TIMEOUT_S):
                await self.token(service, user_id, app_state)
        except McpSignInRequired as exc:
            return "sign_in_required", str(exc), workspace_host
        except Exception as exc:  # noqa: BLE001 — a failed check must not fail the catalog
            _logger.warning(
                "Registry MCP sign-in check failed service=%s error=%s",
                service.id,
                type(exc).__name__,
            )
            return "error", "Couldn't check the sign-in. Test the connection to retry.", None
        return "connected", None, workspace_host

    async def token(self, service: McpService, user_id: str, app_state: Any) -> str | None:
        if service.auth == "databricks_profile":
            return await self._profile_token(service)
        if service.auth == "none":
            return None
        from omnigent.db.db_models import current_workspace_id

        if service.auth in _PROVIDER_LABELS:
            from omnigent.server.connections_registry import connection_providers

            label = _PROVIDER_LABELS[service.auth]
            provider = next(p for p in connection_providers() if p.name == service.auth)
            store = getattr(app_state, f"{provider.name}_store", None)
            client = getattr(app_state, f"{provider.name}_client", None)
            if store is None or provider.credential_resolver is None:
                raise ConnectionError(f"{label} sign-in is not set up on this server.")
            # One refresh at a time per account: a status check and a call can race.
            key = (current_workspace_id(), user_id, f"provider:{provider.name}")
            async with self._locks.setdefault(key, asyncio.Lock()):
                payload = await provider.credential_resolver(user_id, store=store, client=client)
            if not payload or not isinstance(payload.get("token"), str):
                if await asyncio.to_thread(store.get, user_id) is None:
                    raise McpSignInRequired(f"Connect your {label} account in Settings > MCP.")
                raise McpSignInRequired(
                    f"Your {label} sign-in has expired or was revoked. "
                    "Reconnect it in Settings > MCP."
                )
            return payload["token"]

        assert self.store is not None
        key = (current_workspace_id(), user_id, service.id)
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            conn = await asyncio.to_thread(
                self.store.get, user_id, f"mcp:{service.id}", with_secret=True
            )
            if conn is None or not conn.secret or not conn.secret.get("access_token"):
                raise McpSignInRequired("Connect this MCP account in Settings > MCP")
            expiry = conn.metadata.get("expires_at")
            if service.oauth and expiry is not None and float(expiry) <= time.time() + 30:
                refresh = conn.secret.get("refresh_token")
                if not refresh:
                    raise McpSignInRequired("Reconnect this MCP account in Settings > MCP")
                tokens = await self.exchange(
                    service, {"grant_type": "refresh_token", "refresh_token": refresh}
                )
                if tokens.get("refresh_token") is None:
                    tokens["refresh_token"] = refresh
                try:
                    updated = await asyncio.to_thread(
                        self.store.update_secret,
                        user_id,
                        f"mcp:{service.id}",
                        secret=tokens,
                        metadata=self.metadata(tokens),
                    )
                except SecretTooLargeError as exc:
                    raise ConnectionError(str(exc)) from None
                if not updated:
                    raise McpSignInRequired("MCP account disconnected")
                return str(tokens["access_token"])
            return str(conn.secret["access_token"])

    async def _profile_token(self, service: McpService) -> str:
        """Mint a bearer from the server's own Databricks CLI profile, bounded by the timeout."""
        assert service.profile is not None
        mint = self._profile_mints.get(service.profile)
        if mint is None or mint.done():
            # Callers share one mint per profile, so a hung CLI holds one thread, not one per call.
            mint = asyncio.ensure_future(
                asyncio.to_thread(self._mint_profile_token, service.profile)
            )
            mint.add_done_callback(_consume_mint_outcome)
            self._profile_mints[service.profile] = mint
        try:
            return await asyncio.wait_for(asyncio.shield(mint), service.timeout)
        except Exception as exc:  # noqa: BLE001 — SDK errors may contain profile details
            _logger.warning(
                "Registry MCP profile token failed service=%s error=%s",
                service.id,
                type(exc).__name__,
            )
            raise ConnectionError(
                f"Databricks profile {service.profile!r} could not authenticate. Run "
                f"`databricks auth login --profile {service.profile}` on the server host."
            ) from None

    def _mint_profile_token(self, profile: str) -> str:
        """Blocking; the SDK caches the token and renews it before it expires."""
        from omnigent.inner.credential_proxy import DatabricksProfileTokenProvider

        provider = self._profile_tokens.get(profile)
        if provider is None:
            # No throttle: a second cache over the SDK's could outlive the token.
            provider = self._profile_tokens.setdefault(
                profile, DatabricksProfileTokenProvider(profile, refresh_interval=0)
            )
        try:
            return provider.resolve()
        except Exception:
            # Rebuild from the profile file on the next call, after a fresh CLI login.
            if self._profile_tokens.get(profile) is provider:
                self._profile_tokens.pop(profile, None)
            raise

    @staticmethod
    def metadata(tokens: dict[str, Any]) -> dict[str, Any]:
        expiry = tokens.get("expires_in")
        if expiry is None:
            return {"expires_at": None}
        try:
            seconds = float(expiry)
            if isinstance(expiry, bool) or not math.isfinite(seconds) or seconds < 0:
                raise ValueError
        except (TypeError, ValueError, OverflowError):
            raise ConnectionError("MCP provider returned an invalid token expiry") from None
        return {"expires_at": time.time() + seconds}

    async def exchange(self, service: McpService, data: dict[str, Any]) -> dict[str, Any]:
        oauth = service.oauth
        assert oauth is not None
        data = {**data, "client_id": oauth.client_id}
        if oauth.client_secret_env:
            secret = os.environ.get(oauth.client_secret_env)
            if not secret:
                raise ConnectionError("MCP OAuth client secret is not configured")
            data["client_secret"] = secret
        if oauth.resource:
            data["resource"] = oauth.resource
        try:
            async with httpx.AsyncClient(follow_redirects=False, timeout=20) as client:
                response = await client.post(
                    oauth.token_url, data=data, headers={"Accept": "application/json"}
                )
        except httpx.RequestError:
            raise ConnectionError(
                "MCP authorization could not reach the provider; try again"
            ) from None
        if response.status_code in {400, 401}:
            # OAuth reports an expired or revoked grant as invalid_grant (HTTP 400).
            raise McpSignInRequired("MCP authorization failed; reconnect the account")
        if response.status_code != 200:
            raise ConnectionError("MCP authorization failed; reconnect the account")
        try:
            tokens = response.json()
        except ValueError:
            raise ConnectionError("MCP provider returned an invalid token response") from None
        if not isinstance(tokens, dict):
            raise ConnectionError("MCP provider returned an invalid token response")
        access_token = tokens.get("access_token")
        token_type = tokens.get("token_type", "Bearer")
        refresh_token = tokens.get("refresh_token")
        if (
            not isinstance(access_token, str)
            or not access_token
            or any(c.isspace() for c in access_token)
            or not isinstance(token_type, str)
            or token_type.lower() != "bearer"
            or (
                refresh_token is not None
                and (not isinstance(refresh_token, str) or not refresh_token)
            )
        ):
            raise ConnectionError("MCP provider did not return a valid bearer grant")
        self.metadata(tokens)
        return tokens

    async def execute(
        self,
        service_id: str,
        user_id: str,
        app_state: Any,
        *,
        tool: str | None = None,
        arguments: dict[str, Any] | None = None,
    ) -> Any:
        service = self.service(service_id, user_id)
        if tool is not None and not service.allows_tool(tool):
            raise ConnectionError("Tool is not allowed by the MCP registry")
        token = await self.token(service, user_id, app_state)
        return await self._request(
            service, token, tool=tool, arguments=arguments, timeout=service.timeout
        )

    async def probe(self, service_id: str, user_id: str, app_state: Any) -> Any:
        """List the allowed tools for an interactive connection test within one budget.

        The budget covers the credential lookup, discovery and session close, so a stalled
        service does not keep the user waiting for its full timeout.
        """
        service = self.service(service_id, user_id)
        budget = min(service.timeout, PROBE_TIMEOUT_S)
        deadline = asyncio.get_running_loop().time() + budget
        # A cancelled refresh could lose a rotated refresh token, so it finishes unobserved.
        lookup = asyncio.ensure_future(self.token(service, user_id, app_state))
        self._token_lookups.add(lookup)
        lookup.add_done_callback(self._settle_token_lookup)
        try:
            token = await asyncio.wait_for(asyncio.shield(lookup), budget)
            return await self._request(
                service,
                token,
                timeout=deadline - asyncio.get_running_loop().time(),
                probe=True,
            )
        except (TimeoutError, McpUpstreamError) as exc:
            if isinstance(exc, McpUpstreamError) and exc.kind != "timeout":
                raise
            raise McpUpstreamError(
                f"MCP connection test did not finish within {budget} seconds, so the "
                "connection status is unknown. Try again; if it keeps timing out, check "
                "the service's availability.",
                kind="timeout",
            ) from None

    def _settle_token_lookup(self, lookup: asyncio.Future[Any]) -> None:
        self._token_lookups.discard(lookup)
        if not lookup.cancelled():
            lookup.exception()  # a lookup that outlived its probe has no one to report to

    async def _request(
        self,
        service: McpService,
        token: str | None,
        *,
        timeout: float,
        tool: str | None = None,
        arguments: dict[str, Any] | None = None,
        probe: bool = False,
    ) -> Any:
        """Run one MCP operation on a fresh session; a probe bounds its own session close."""
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            async with asyncio.timeout(timeout) as deadline:
                tls = await _tls_context()
                async with httpx.AsyncClient(
                    headers=headers,
                    follow_redirects=False,
                    timeout=service.timeout,
                    verify=tls,
                    event_hooks={"response": [_reject_unanswered_request]},
                ) as client:
                    opened: dict[str, str | None] = {}
                    try:
                        async with (
                            streamable_http_client(
                                service.url, http_client=client, terminate_on_close=not probe
                            ) as (read, write, session_id),
                            ClientSession(read, write) as session,
                        ):
                            try:
                                initialized = await session.initialize()
                                opened["version"] = str(initialized.protocolVersion)
                                return await self._operate(session, service, tool, arguments)
                            finally:
                                opened["id"] = session_id()
                    finally:
                        if probe:
                            await _end_probe_session(client, service, opened, deadline)
        except ConnectionError:
            raise
        except Exception as exc:  # noqa: BLE001 — transport errors may contain credentials
            failure = _upstream_error(exc, service.auth, token)
            _logger.warning(
                "Registry MCP request failed service=%s tool=%s failure=%s http_status=%s "
                "rpc_code=%s",
                service.id,
                tool or "tools/list",
                failure.kind,
                failure.status_code,
                failure.rpc_code,
            )
            raise failure from None

    @staticmethod
    async def _operate(
        session: ClientSession,
        service: McpService,
        tool: str | None,
        arguments: dict[str, Any] | None,
    ) -> Any:
        if tool is not None:
            return await session.call_tool(tool, arguments or {})
        allowed = service.tool_matcher()
        tools = []
        cursor = None
        for _ in range(100):
            result = await session.list_tools(cursor=cursor)
            tools.extend(t for t in result.tools if allowed(t.name))
            cursor = result.nextCursor
            if not cursor:
                return tools
        raise ConnectionError("MCP tool catalog exceeded the pagination limit")


async def _end_probe_session(
    client: httpx.AsyncClient,
    service: McpService,
    opened: dict[str, str | None],
    deadline: asyncio.Timeout,
) -> None:
    """Ask the upstream to drop a probe's session, within what is left of the probe's budget.

    The SDK's own close would wait the service's full timeout, even after the budget ran out.
    """
    loop = asyncio.get_running_loop()
    remaining = min((deadline.when() or loop.time()) - loop.time(), PROBE_CLOSE_TIMEOUT_S)
    if not opened.get("id") or remaining <= 0:
        return
    # This close is bounded by itself, so the outer deadline cannot discard the answer.
    deadline.reschedule(None)
    headers = {"mcp-session-id": str(opened["id"])}
    if opened.get("version"):
        headers["mcp-protocol-version"] = str(opened["version"])
    try:
        async with asyncio.timeout(remaining):
            await client.delete(service.url, headers=headers)
    except Exception:  # noqa: BLE001 — the upstream expires a session left open
        _logger.info("Registry MCP probe session close did not finish service=%s", service.id)


def _consume_mint_outcome(mint: asyncio.Future[str]) -> None:
    """Mark a shared mint's error retrieved, so a mint every caller gave up on logs nothing."""
    if not mint.cancelled():
        mint.exception()


def _check_profile_services(services: list[McpService]) -> None:
    """Allow the server's own Databricks identity only on the single-user local runtime."""
    from omnigent.server.auth import local_single_user_enabled, resolve_auth_source

    profiled = [s.id for s in services if s.auth == "databricks_profile"]
    if not profiled:
        return
    try:
        import databricks.sdk.config  # noqa: F401
    except ImportError:
        raise ValueError("auth=databricks_profile requires the 'databricks' extra") from None
    if not (local_single_user_enabled() and resolve_auth_source() == "header"):
        raise ValueError(
            f"MCP services {', '.join(profiled)} use auth=databricks_profile, which is only "
            "for single-user local servers: every user would act as the server's own "
            "Databricks identity"
        )


def build_mcp_registry_from_env(db_uri: str) -> McpRegistry | None:
    """Build the operator catalog named by ``OMNIGENT_MCP_REGISTRY``, or ``None`` when unset.

    Invalid catalogs and missing ciphers raise so every server entrypoint fails at startup.
    """
    config = McpRegistryConfig.from_env()
    if config is None:
        return None
    cipher = build_secret_cipher()
    return McpRegistry(config, CredentialStore(db_uri, cipher) if cipher else None)


class McpOAuthHooks:
    """Reuse the existing user-bound OAuth connect/callback/disconnect routes."""

    def __init__(self, registry: McpRegistry, service: McpService) -> None:
        assert registry.store is not None
        self.registry = registry
        self.service = service
        self.provider = f"mcp-{service.id}"
        self.store = McpConnectionStore(registry.store, service.id)

    def signing_key(self) -> str:
        return self.registry.state_secret

    def status_fields(self, connection: ProviderConnection | None) -> dict[str, Any]:  # noqa: ARG002
        return {}

    def begin(self, request: Any, build_state: Any) -> ConnectStart:
        oauth = self.service.oauth
        assert oauth is not None
        from omnigent.server.auth import RESERVED_USER_LOCAL
        from omnigent.server.routes._auth_helpers import require_user

        user_id = require_user(request, request.app.state.mcp_registry_auth) or RESERVED_USER_LOCAL
        self.registry.service(self.service.id, user_id)
        verifier = secrets.token_urlsafe(48)
        nonce = secrets.token_urlsafe(32)
        assert self.registry.store is not None
        try:
            self.registry.store.upsert(
                user_id,
                f"mcp-pending:{self.service.id}",
                secret={"verifier": verifier, "nonce": nonce},
                metadata={},
            )
        except SecretTooLargeError as exc:
            raise ConnectionError(str(exc)) from None
        params = {
            "client_id": oauth.client_id,
            "response_type": "code",
            "redirect_uri": self.redirect_uri(),
            "scope": " ".join(oauth.scopes),
            "state": build_state({"nonce": nonce, "service": self.service.id}),
            "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode(),
            "code_challenge_method": "S256",
        }
        if oauth.resource:
            params["resource"] = oauth.resource
        separator = "&" if "?" in oauth.authorize_url else "?"
        return ConnectStart(authorize_url=oauth.authorize_url + separator + urlencode(params))

    def redirect_uri(self) -> str:
        base = str(self.registry.config.public_url).rstrip("/")
        return f"{base}/v1/connections/{self.provider}/callback"

    async def complete(self, user_id: str, code: str, claims: dict[str, Any]) -> None:
        self.registry.service(self.service.id, user_id)
        store = self.registry.store
        assert store is not None
        pending = await asyncio.to_thread(
            store.get, user_id, f"mcp-pending:{self.service.id}", with_secret=True
        )
        if (
            not pending
            or not pending.secret
            or claims.get("service") != self.service.id
            or not secrets.compare_digest(
                str(pending.secret.get("nonce", "")), str(claims.get("nonce", ""))
            )
        ):
            raise ConnectionError("MCP authorization expired; try connecting again")
        await asyncio.to_thread(store.delete, user_id, f"mcp-pending:{self.service.id}")
        tokens = await self.registry.exchange(
            self.service,
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri(),
                "code_verifier": pending.secret["verifier"],
            },
        )
        try:
            await asyncio.to_thread(
                store.upsert,
                user_id,
                f"mcp:{self.service.id}",
                secret=tokens,
                metadata=self.registry.metadata(tokens),
            )
        except SecretTooLargeError as exc:
            raise ConnectionError(str(exc)) from None

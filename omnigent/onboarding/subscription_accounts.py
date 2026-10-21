"""Several logins of the same subscription CLI, one per ``config_dir``.

A ``subscription`` provider normally rides the CLI's default login
(``~/.claude`` / ``~/.codex``). Giving it a ``config_dir`` pins it to its own
login directory, so a host can keep e.g. two Claude Max accounts and pick one
per session. The directory is handed to the CLI through the env var it already
honors (:data:`~omnigent.onboarding.provider_config.SUBSCRIPTION_CONFIG_DIR_ENV`).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shlex
import sys
from collections.abc import Iterator, Mapping, MutableMapping
from pathlib import Path
from urllib.parse import urlparse

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.harness_aliases import canonicalize_harness
from omnigent.onboarding.provider_config import (
    ANTHROPIC_FAMILY,
    BEDROCK_KIND,
    CLI_CONFIG_KIND,
    DATABRICKS_KIND,
    OPENAI_FAMILY,
    SESSION_PROVIDER_ENV,
    SUBSCRIPTION_CONFIG_DIR_ENV,
    SUBSCRIPTION_KIND,
    SUBSCRIPTION_TOKEN_ENV,
    ProviderEntry,
    default_provider_for_harness,
    harness_family,
    load_config,
    load_providers,
    provider_families,
    provider_family_for_harness,
    session_provider,
    session_provider_name,
    subscription_config_dir,
    subscription_token,
)

_logger = logging.getLogger(__name__)

_CLI_FAMILY: dict[str, str] = {"claude": ANTHROPIC_FAMILY, "codex": OPENAI_FAMILY}
# The harness whose provider decides each CLI's login directory.
_CLI_HARNESS: dict[str, str] = {"claude": "claude-sdk", "codex": "codex"}

# Variables Claude takes over its stored login, or that send its requests
# elsewhere: https://code.claude.com/docs/en/authentication#authentication-precedence
CLAUDE_CREDENTIAL_ENV: frozenset[str] = frozenset(
    {
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_CUSTOM_HEADERS",
        "ANTHROPIC_FEDERATION_RULE_ID",
        "ANTHROPIC_PROFILE",
        "ANTHROPIC_UNIX_SOCKET",
        "AWS_BEARER_TOKEN_BEDROCK",
        "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
        "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
        "CLAUDE_CODE_USE_ANTHROPIC_AWS",
        "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_FOUNDRY",
        "CLAUDE_CODE_USE_GATEWAY",
        "CLAUDE_CODE_USE_MANTLE",
        "CLAUDE_CODE_USE_VERTEX",
    }
)


def subscription_home_env(entry: ProviderEntry) -> dict[str, str]:
    """Return the env var that points *entry*'s CLI at its login directory.

    :param entry: Any provider entry.
    :returns: e.g. ``{"CLAUDE_CONFIG_DIR": "/home/u/.claude-max2"}``; empty when
        the entry is not a subscription with a ``config_dir``.
    """
    path = subscription_config_dir(entry)
    var = SUBSCRIPTION_CONFIG_DIR_ENV.get(entry.cli or "")
    if path is None or var is None:
        return {}
    return {var: str(path)}


def subscription_token_env(entry: ProviderEntry) -> dict[str, str]:
    """Return the env var that hands *entry*'s account token to its CLI.

    :param entry: Any provider entry.
    :returns: e.g. ``{"CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-..."}``; empty
        when the entry is not a subscription with a ``token_ref``.
    :raises OmnigentError: ``harness_not_configured`` when the token is not set.
    """
    var = SUBSCRIPTION_TOKEN_ENV.get(entry.cli or "")
    if var is None:
        return {}
    try:
        token = subscription_token(entry)
    except OmnigentError as exc:
        raise OmnigentError(
            f"Subscription account {entry.name!r} has no token: {exc.message} "
            f"Create one with `{entry.cli} setup-token`.",
            code=ErrorCode.HARNESS_NOT_CONFIGURED,
        ) from exc
    return {var: token} if token else {}


def claude_account_env(pinned: str | None = None) -> dict[str, str]:
    """Return the token env for the Claude account this process runs on.

    The account is the agent's pinned provider, else the session's choice or
    the host default (see
    :func:`~omnigent.onboarding.provider_config.get_default_provider`).

    :param pinned: The provider an agent spec pins via ``executor.auth``, if any.
    :returns: e.g. ``{"CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-..."}``; empty
        for an account that uses its stored login.
    :raises OmnigentError: ``harness_not_configured`` when the account's token
        is not set.
    """
    config = load_config()
    entry = (
        load_providers(config).get(pinned)
        if pinned
        else default_provider_for_harness(config, "claude-sdk")
    )
    if entry is None or entry.kind != SUBSCRIPTION_KIND or entry.cli != "claude":
        return {}
    return subscription_token_env(entry)


def is_named_account(entry: ProviderEntry) -> bool:
    """Whether *entry* is one particular account, which nothing may stand in for.

    A subscription is when the session chose it, or it has a login directory or
    token of its own. A plain entry that is the default, or that an agent spec
    pins, means whatever the CLI is signed in to, host-wide token included.

    :param entry: Any provider entry.
    """
    return entry.kind == SUBSCRIPTION_KIND and (
        is_chosen_provider(entry) or entry.config_dir is not None or entry.token_ref is not None
    )


def is_chosen_provider(entry: ProviderEntry, *, pinned: bool = False) -> bool:
    """Whether the session or, when *pinned*, the agent spec names *entry*."""
    return pinned or entry.name == session_provider_name()


def chosen_provider_unusable(entry: ProviderEntry, cli: str) -> OmnigentError:
    """Return the error for a chosen provider that would leave *cli* on its own login.

    :param entry: The provider that cannot authenticate the CLI.
    :param cli: The CLI's name, e.g. ``"Codex"``.
    """
    return OmnigentError(
        f"Provider {entry.name!r} was chosen for this session but cannot route {cli}: it does "
        f"not serve {cli}, or its credential is not available on this host. Check it with "
        "`omnigent setup`, or start a session on another provider.",
        code=ErrorCode.HARNESS_NOT_CONFIGURED,
    )


def claude_account_env_unset(entry: ProviderEntry, *, cwd: Path | None = None) -> tuple[str, ...]:
    """Return the inherited variables an SDK Claude process on *entry* must drop.

    :param entry: The provider the process runs on.
    :param cwd: The process's working directory, whose settings also apply.
    :returns: Sorted names; empty unless *entry* is a named Claude account.
    :raises OmnigentError: ``harness_not_configured`` when Claude's settings supply
        another credential.
    """
    if entry.cli != "claude" or not is_named_account(entry):
        return ()
    require_no_settings_credential(entry, cwd=cwd)
    return tuple(sorted(CLAUDE_CREDENTIAL_ENV - subscription_token_env(entry).keys()))


def _overrides_login(name: str, value: object) -> bool:
    """Whether *value* makes Claude's *name* variable replace its login.

    A flag that is off, Anthropic's own endpoint and headers without a credential
    leave the login in place.
    """
    text = str(value or "").strip().lower()
    if name.startswith("CLAUDE_CODE_USE_"):
        return text not in ("", "0", "false", "no", "off")
    if name == "ANTHROPIC_BASE_URL":
        host = urlparse(text).hostname or ""
        return bool(text) and host != "anthropic.com" and not host.endswith(".anthropic.com")
    if name == "ANTHROPIC_CUSTOM_HEADERS":
        return re.search(r"^\s*(authorization|x-api-key)\s*:", text, re.MULTILINE) is not None
    return bool(text)


def _settings_credential(settings: Mapping[str, object], entry: ProviderEntry) -> str | None:
    """Return the first setting that replaces *entry*'s login, e.g. ``"apiKeyHelper"``."""
    if settings.get("apiKeyHelper"):
        return "apiKeyHelper"
    env = settings.get("env")
    if not isinstance(env, dict):
        return None
    for name in sorted(CLAUDE_CREDENTIAL_ENV & env.keys()):
        # Even an empty value here replaces the token of an account that has one.
        drops_token = entry.token_ref is not None and name == SUBSCRIPTION_TOKEN_ENV["claude"]
        if drops_token or _overrides_login(name, env[name]):
            return f"env.{name}"
    return None


def _claude_settings(directory: Path, cwd: Path | None) -> Iterator[tuple[str, dict[str, object]]]:
    """Yield the settings Claude applies with login *directory*, started in *cwd*."""
    from omnigent.onboarding.ambient import claude_user_settings_path, read_claude_managed_settings

    managed = read_claude_managed_settings()
    if managed is not None:
        yield "Claude's managed settings", managed
    env = {**os.environ, SUBSCRIPTION_CONFIG_DIR_ENV["claude"]: str(directory)}
    paths = [claude_user_settings_path(cwd, env)]
    if cwd is not None:
        paths += [cwd / ".claude" / name for name in ("settings.json", "settings.local.json")]
    for path in paths:
        try:
            settings = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(settings, dict):
            yield str(path), settings


def require_no_settings_credential(
    entry: ProviderEntry, directory: Path | None = None, cwd: Path | None = None
) -> None:
    """Fail when Claude's settings would sign it in as something other than *entry*.

    Settings beat both a stored login and ``CLAUDE_CODE_OAUTH_TOKEN``, and nothing
    in the launch environment can switch them off.

    :param entry: The named account; only ``claude`` subscriptions are checked.
    :param directory: The login directory Claude starts with; defaults to *entry*'s.
    :param cwd: Claude's working directory, to check project settings too.
    :raises OmnigentError: ``harness_not_configured`` naming the file and the setting.
    """
    if entry.kind != SUBSCRIPTION_KIND or entry.cli != "claude":
        return
    for source, settings in _claude_settings(directory or subscription_login_dir(entry), cwd):
        setting = _settings_credential(settings, entry)
        if setting is not None:
            raise OmnigentError(
                f"Account {entry.name!r} cannot be used: {source} sets {setting}, which "
                "Claude uses instead of the account's login. Remove that setting, or run "
                "the session on a provider that uses it.",
                code=ErrorCode.HARNESS_NOT_CONFIGURED,
            )


def _default_login_dir(cli: str, env: Mapping[str, str]) -> Path:
    """Return where *cli* keeps its login when no ``config_dir`` is configured."""
    configured = env.get(SUBSCRIPTION_CONFIG_DIR_ENV[cli])
    if configured:
        return Path(configured).expanduser()
    return Path.home() / (".claude" if cli == "claude" else ".codex")


def subscription_login_dir(entry: ProviderEntry, env: Mapping[str, str] | None = None) -> Path:
    """Return the directory *entry*'s login lives in.

    :param entry: A ``claude`` / ``codex`` subscription entry.
    :param env: Environment consulted when the entry has no ``config_dir``;
        defaults to this process's.
    :returns: The ``config_dir``, else the CLI's env/home default.
    """
    return subscription_config_dir(entry) or _default_login_dir(
        str(entry.cli), os.environ if env is None else env
    )


def subscription_login_command(entry: ProviderEntry) -> str:
    """Return the shell command that signs *entry*'s account in.

    :param entry: A ``claude`` / ``codex`` subscription entry.
    :returns: e.g. ``"CLAUDE_CONFIG_DIR=/home/u/.claude-max2 claude auth login --claudeai"``,
        or ``"claude setup-token"`` for a token account.
    """
    from omnigent.onboarding.harness_install import harness_install_spec

    if entry.token_ref is not None:
        return shlex.join([str(entry.cli), "setup-token"])

    spec = harness_install_spec(_CLI_FAMILY[str(entry.cli)])
    argv = [str(entry.cli), *(spec.login_args or ())] if spec is not None else [str(entry.cli)]
    prefix = " ".join(f"{k}={shlex.quote(v)}" for k, v in subscription_home_env(entry).items())
    return " ".join(filter(None, [prefix, shlex.join(argv)]))


def subscription_logged_in(entry: ProviderEntry) -> bool:
    """Whether *entry*'s account has a usable stored login. Local and never raises.

    Reads the credential file in the login directory; on macOS, where Claude
    keeps its token in the Keychain, asks ``claude auth status`` for that
    directory instead.

    :param entry: A ``claude`` / ``codex`` subscription entry.
    :returns: ``True`` when a login is present.
    """
    from omnigent.onboarding.ambient import claude_auth_has_credential, codex_auth_has_credential

    if entry.token_ref is not None:
        try:
            return bool(subscription_token(entry))
        except OmnigentError:
            return False
    try:
        directory = subscription_login_dir(entry)
    except OmnigentError:
        return False
    if entry.cli == "codex":
        return codex_auth_has_credential(directory / "auth.json")
    if claude_auth_has_credential(directory / ".credentials.json"):
        return True
    if sys.platform == "darwin":
        from omnigent.onboarding.harness_install import harness_cli_logged_in

        return harness_cli_logged_in(
            ANTHROPIC_FAMILY, env={SUBSCRIPTION_CONFIG_DIR_ENV["claude"]: str(directory)}
        )
    return False


def require_subscription_login(entry: ProviderEntry) -> None:
    """Fail loudly when *entry*'s account is not logged in.

    :param entry: Any provider entry; only ``claude`` / ``codex`` subscriptions
        are checked.
    :raises OmnigentError: When the account has no usable login, naming the
        account and the command that signs it in.
    """
    if entry.kind != SUBSCRIPTION_KIND or entry.cli not in _CLI_FAMILY:
        return
    if subscription_logged_in(entry):
        return
    if entry.token_ref is not None:
        if not entry.token_ref.startswith("keychain:"):
            subscription_token(entry)  # Raises: the reference itself is unsupported.
        raise OmnigentError(
            f"Subscription account {entry.name!r} has no token stored as "
            f"{entry.token_ref!r}. Create one with `{subscription_login_command(entry)}` "
            "and add it with `omnigent setup`.",
            code=ErrorCode.INVALID_INPUT,
        )
    raise OmnigentError(
        f"Subscription account {entry.name!r} is not logged in "
        f"(login directory {subscription_login_dir(entry)}). "
        f"Sign in on this host with: {subscription_login_command(entry)}",
        code=ErrorCode.INVALID_INPUT,
    )


def require_pinned_account_dir(entry: ProviderEntry) -> None:
    """Fail when an SDK harness pinned to *entry* would inherit another account's login.

    :param entry: The provider the agent spec pins; only subscriptions are checked.
    :raises OmnigentError: When this process's login directory is another account's.
    """
    if entry.kind == SUBSCRIPTION_KIND and entry.cli in _CLI_FAMILY:
        require_subscription_dir_active(entry, subscription_login_dir(entry))


def _is_other_account_dir(entry: ProviderEntry, directory: Path) -> bool:
    """Whether *directory* is another account's ``config_dir``, not the CLI's own default."""
    active = os.path.realpath(directory.expanduser())
    for other in load_providers(load_config()).values():
        if other.name == entry.name or other.cli != entry.cli:
            continue
        try:
            configured = subscription_config_dir(other)
        except OmnigentError:
            continue
        if configured is not None and os.path.realpath(configured) == active:
            return active != os.path.realpath(_default_login_dir(str(entry.cli), {}))
    return False


def require_subscription_dir_active(entry: ProviderEntry, active_dir: Path) -> None:
    """Fail when this process is not using the login directory *entry* needs.

    Native CLIs inherit the runner's login directory, which the host sets from
    the session's account. A spec-pinned account with a different directory
    would otherwise run on the wrong login; so would one that uses the CLI's own
    login when the active directory belongs to another account.

    :param entry: Any provider entry.
    :param active_dir: The directory this process's CLI would use.
    :raises OmnigentError: When *entry*'s ``config_dir`` differs from it, or *entry*
        has none and it is another account's.
    """
    configured = subscription_config_dir(entry)
    if configured is not None:
        if os.path.realpath(configured) == os.path.realpath(active_dir.expanduser()):
            return
        uses = str(configured)
    else:
        if entry.token_ref is not None or not _is_other_account_dir(entry, active_dir):
            return
        uses = f"the {entry.cli} CLI's own login directory"
    raise OmnigentError(
        f"Subscription account {entry.name!r} uses {uses}, but this session runs "
        f"with {active_dir}. Choose {entry.name!r} as the session's account when "
        "creating the session instead of pinning it in the agent spec.",
        code=ErrorCode.INVALID_INPUT,
    )


def require_session_account_dir(
    cli: str,
    launch_dir: Path,
    launch_env: Mapping[str, str] | None = None,
    *,
    pinned: str | None = None,
    cwd: Path | None = None,
) -> None:
    """Fail when the CLI would not start on the account it has to run on.

    The host points the runner at the account the session chose, but an agent
    spec's ``env`` or the host's harness startup command can still move the
    CLI to another login directory or hand it another credential.

    :param cli: The subscription CLI, e.g. ``"claude"``.
    :param launch_dir: The login directory the CLI process would use, e.g.
        ``Path("/srv/claude")``.
    :param launch_env: The environment the CLI process starts with, used to
        check its credentials. ``None`` skips that check.
    :param pinned: The provider the agent spec pins, which wins over the session's.
    :param cwd: The directory the CLI starts in, whose settings also apply.
    :raises OmnigentError: ``harness_not_configured`` when the account is a *cli*
        subscription and its login directory, token or settings differ.
    """
    config = load_config()
    if pinned:
        entry = load_providers(config).get(pinned)
    else:
        entry = session_provider(config)
        if entry is None:
            default = default_provider_for_harness(config, _CLI_HARNESS[cli])
            if default is not None and is_named_account(default):
                require_no_settings_credential(default, launch_dir, cwd)
            return
    if entry is None or entry.kind != SUBSCRIPTION_KIND or entry.cli != cli:
        return
    if not is_named_account(entry):
        # A pin of the CLI's own login accepts whatever signs that in.
        require_subscription_dir_active(entry, launch_dir)
        return
    token_env = subscription_token_env(entry)
    if launch_env is not None and cli == "claude":
        wrong = {k for k, v in token_env.items() if launch_env.get(k) != v} | {
            name
            for name in CLAUDE_CREDENTIAL_ENV - token_env.keys()
            if _overrides_login(name, launch_env.get(name))
        }
        if wrong:
            raise OmnigentError(
                f"This session runs on account {entry.name!r}, but the agent's env or this "
                f"host's {cli} startup command sets a different {sorted(wrong)[0]}. Remove "
                "that setting, or start the session on the account it belongs to.",
                code=ErrorCode.HARNESS_NOT_CONFIGURED,
            )
    expected = subscription_login_dir(entry)
    if os.path.realpath(expected) != os.path.realpath(launch_dir):
        raise OmnigentError(
            f"This session runs on account {entry.name!r} ({expected}), but its {cli} "
            f"terminal would start with the login in {launch_dir}: the agent's env or this "
            f"host's {cli} startup command changes {SUBSCRIPTION_CONFIG_DIR_ENV[cli]} or HOME. "
            "Remove that setting, or start the session on the account that uses that directory.",
            code=ErrorCode.HARNESS_NOT_CONFIGURED,
        )
    require_no_settings_credential(entry, launch_dir, cwd)


# Harnesses that start Claude's or Codex's own CLI, in every spelling specs use.
_CLI_LOGIN_HARNESSES: frozenset[str] = frozenset(
    {"claude-native", "native-claude", "claude-sdk", "claude_sdk"}
    | {"codex-native", "native-codex", "codex"}
)
# The harnesses that run on a chosen ``providers:`` entry and on nothing else.
_ACCOUNT_HARNESSES: frozenset[str] = _CLI_LOGIN_HARNESSES | {"openai-agents", "agents_sdk"}


def require_account_harness(harness: str | None) -> None:
    """Fail unless a session of *harness* can run on a chosen provider.

    Pi, Antigravity and the rest mix providers or keep a login of their own, so a
    choice would be dropped without a word.

    :param harness: The session's harness, e.g. ``"claude-native"``.
    :raises OmnigentError: ``invalid_input`` when it cannot.
    """
    if canonicalize_harness(harness) not in _ACCOUNT_HARNESSES:
        raise OmnigentError(
            f"The {harness or 'unknown'!r} harness cannot run on a chosen provider; "
            "only Claude and Codex harnesses can.",
            code=ErrorCode.INVALID_INPUT,
        )


def _serves_harness(entry: ProviderEntry, harness: str) -> bool:
    """Return whether a session of *harness* can run on *entry*."""
    harness = canonicalize_harness(harness) or harness
    if harness not in _ACCOUNT_HARNESSES:
        return False
    if provider_family_for_harness(harness) not in provider_families(entry):
        return False
    if entry.kind == BEDROCK_KIND:
        return harness in ("claude-native", "native-claude")
    return entry.kind != SUBSCRIPTION_KIND or harness in _CLI_LOGIN_HARNESSES


def _bound_provider_name(config: dict[str, object], harness: str) -> str | None:
    """Return the provider this host's ``inference.harnesses`` binds *harness* to, if any."""
    from omnigent.inference_config import binding_for_harness

    try:
        binding = binding_for_harness(config, harness)
    except ValueError as exc:
        raise OmnigentError(
            f"Invalid 'inference' settings in ~/.omnigent/config.yaml: {exc}",
            code=ErrorCode.INVALID_INPUT,
        ) from exc
    return binding.provider if binding is not None else None


def require_no_other_binding(
    config: dict[str, object], entry: ProviderEntry, harness: str
) -> None:
    """Fail when the host binds *harness* to another provider than the chosen *entry*.

    An ``inference.harnesses`` binding decides the provider before anything else,
    so the choice would be dropped without a word.

    :param config: The parsed ``~/.omnigent/config.yaml`` mapping.
    :param entry: The provider the session chose.
    :param harness: The harness that starts, e.g. ``"claude-native"``.
    :raises OmnigentError: ``harness_not_configured`` naming the binding.
    """
    if not _serves_harness(entry, harness):
        return
    bound = _bound_provider_name(config, harness)
    if bound not in (None, entry.name):
        raise OmnigentError(
            f"Provider {entry.name!r} cannot run the {harness!r} harness: 'inference.harnesses' "
            f"in this host's ~/.omnigent/config.yaml binds it to {bound!r}. Choose {bound!r}, or "
            "remove that binding.",
            code=ErrorCode.HARNESS_NOT_CONFIGURED,
        )


def session_runner_env(
    config: dict[str, object], provider: str, harness: str | None
) -> dict[str, str]:
    """Return the runner env for a session that chose *provider*.

    Validates the choice on this host and fails loudly rather than letting
    the session run on another credential.

    :param config: The parsed ``~/.omnigent/config.yaml`` mapping.
    :param provider: The chosen ``providers:`` entry name, e.g. ``"claude-max2"``.
    :param harness: The session's canonical harness, or ``None`` when unknown.
    :returns: :data:`SESSION_PROVIDER_ENV` plus the login-dir env, the chosen
        provider's directory winning for the family it serves.
    :raises OmnigentError: When the provider is not configured here, the harness
        cannot run on it or is bound to another, or it is a subscription that is
        not logged in.
    """
    entry = load_providers(config).get(provider)
    if entry is None:
        raise OmnigentError(
            f"Provider {provider!r} is not configured on this host. Add it under "
            "'providers:' in ~/.omnigent/config.yaml.",
            code=ErrorCode.INVALID_INPUT,
        )
    # Smart Routing has not settled an "auto" session's harness yet.
    if harness is not None and harness != "auto":
        require_account_harness(harness)
        if not _serves_harness(entry, harness):
            raise OmnigentError(
                f"Provider {provider!r} cannot run the {harness!r} harness.",
                code=ErrorCode.INVALID_INPUT,
            )
        require_no_other_binding(config, entry, harness)
    require_subscription_login(entry)
    require_no_settings_credential(entry)
    env = default_accounts_env(config)
    for cli, cli_harness in _CLI_HARNESS.items():
        if entry.cli == cli or harness_family(cli_harness) in provider_families(entry):
            # The chosen provider owns this CLI's family: drop the default's dir.
            env.pop(SUBSCRIPTION_CONFIG_DIR_ENV[cli], None)
    env.update(subscription_home_env(entry))
    env[SESSION_PROVIDER_ENV] = provider
    return env


def default_accounts_env(config: dict[str, object]) -> dict[str, str]:
    """Return the login-dir env for each CLI whose default provider pins one.

    A host exports this into every runner it launches, so native and SDK
    harnesses (and the files Omnigent reads on their behalf) agree on the
    account. Never raises: a malformed config leaves the process defaults.

    :param config: The parsed ``~/.omnigent/config.yaml`` mapping.
    :returns: e.g. ``{"CLAUDE_CONFIG_DIR": "/home/u/.claude-max1"}``.
    """
    env: dict[str, str] = {}
    for cli, harness in _CLI_HARNESS.items():
        try:
            entry = default_provider_for_harness(config, harness)
            if entry is not None and entry.cli == cli:
                env.update(subscription_home_env(entry))
        except OmnigentError as exc:
            _logger.warning("Ignoring %s account directory: %s", cli, exc)
    return env


def apply_default_account_env(harness: str, env: MutableMapping[str, str] | None = None) -> None:
    """Point this process at the default account's login for *harness*.

    For single-session CLI entry points (``omnigent claude`` / ``omnigent
    codex``), whose children inherit the process environment.

    :param harness: ``"claude-native"`` or ``"codex-native"``.
    :param env: The environment to update; defaults to ``os.environ``.
    :raises OmnigentError: ``harness_not_configured`` when the default account
        is a token account whose token is not set, or its settings supply
        another credential.
    """
    target = os.environ if env is None else env
    try:
        entry = default_provider_for_harness(load_config(), harness)
    except OmnigentError:
        return
    if entry is None:
        return
    account_env = {**subscription_home_env(entry), **subscription_token_env(entry)}
    if entry.cli == "claude" and is_named_account(entry):
        require_no_settings_credential(entry)
        for name in CLAUDE_CREDENTIAL_ENV:
            target.pop(name, None)
    target.update(account_env)


def _provider_label(entry: ProviderEntry, family: str) -> str:
    """Describe *entry* for a picker without resolving or revealing credentials."""
    if entry.kind == SUBSCRIPTION_KIND:
        if entry.token_ref is not None:
            return f"{entry.cli} account token"
        return f"{entry.cli} login (own directory)" if entry.config_dir else f"{entry.cli} login"
    if entry.kind == DATABRICKS_KIND:
        return f"Databricks profile {entry.profile}" if entry.profile else "Databricks"
    if entry.kind == CLI_CONFIG_KIND:
        return entry.display_name or f"{entry.cli} provider {entry.model_provider}"
    if entry.kind == BEDROCK_KIND:
        return "AWS Bedrock"
    raw = entry.families.get(family)
    # A base URL may carry a user name and password.
    host = urlparse(raw.base_url).netloc.rpartition("@")[2] if raw is not None else ""
    return f"{entry.kind} · {host}" if host else entry.kind


def _claude_switch_group(entry: ProviderEntry) -> str:
    """Return an opaque id of the Claude directory a session on *entry* uses.

    A session keeps its conversation in that directory, so it can only move
    between providers that share one. Every provider uses the host's own
    Claude directory except a subscription with its own ``config_dir``.

    :param entry: A provider serving the ``anthropic`` family.
    :returns: e.g. ``"3f2a9c1d0b7e"``; never the path itself.
    """
    directory = subscription_config_dir(entry) if entry.cli == "claude" else None
    resolved = directory or _default_login_dir("claude", os.environ)
    return hashlib.sha256(os.path.realpath(resolved).encode()).hexdigest()[:12]


def _accepts_sessions(config: dict[str, object], entry: ProviderEntry, harness: str) -> bool:
    """Whether the host would start a session of *harness* that chose *entry*."""
    try:
        require_subscription_login(entry)
        require_no_settings_credential(entry)
        require_no_other_binding(config, entry, harness)
    except OmnigentError:
        return False
    return True


def provider_choices(
    config: dict[str, object], harness: str
) -> list[dict[str, str | bool | None]]:
    """List the configured providers a session of *harness* could run on.

    :param config: The parsed ``~/.omnigent/config.yaml`` mapping.
    :param harness: A canonical harness, e.g. ``"claude-native"``.
    :returns: Rows of ``name`` / ``kind`` / ``label`` / ``default`` / ``ready``
        / ``switch_group``; ``ready`` is ``False`` when the host would refuse a
        session on it (not logged in, or its settings replace it), and a running
        Claude session can switch between rows with the same ``switch_group``
        (``None`` for other families).
        Empty for a harness with no provider family.
    :raises OmnigentError: If the provider config is malformed.
    """
    family = provider_family_for_harness(harness)
    if family is None:
        return []
    default = default_provider_for_harness(config, harness)
    default_name = _bound_provider_name(config, harness) or (default.name if default else None)
    rows: list[dict[str, str | bool | None]] = []
    for entry in load_providers(config).values():
        if not _serves_harness(entry, harness):
            continue
        try:
            ready = _accepts_sessions(config, entry, harness)
            switch_group = _claude_switch_group(entry) if family == ANTHROPIC_FAMILY else None
        except OmnigentError as exc:
            # One unusable entry, e.g. an unset variable in config_dir, keeps the others.
            _logger.warning("Provider %s cannot be used: %s", entry.name, exc)
            ready, switch_group = False, None
        rows.append(
            {
                "name": entry.name,
                "kind": entry.kind,
                "label": _provider_label(entry, family),
                "default": entry.name == default_name,
                "ready": ready,
                "switch_group": switch_group,
            }
        )
    return rows


# The CLI families an agent can pick a child session's account for, each with
# the harness whose provider listing describes it.
ACCOUNT_CLI_HARNESSES: dict[str, str] = {"claude": "claude-native", "codex": "codex-native"}


def host_provider_summary(config: dict[str, object]) -> list[dict[str, object]]:
    """List this host's providers for an agent choosing a child session's account.

    :param config: The parsed ``~/.omnigent/config.yaml`` mapping.
    :returns: One row per provider: ``name``, ``kind``, ``label``, ``clis`` (the
        CLI families it serves, e.g. ``["claude"]``), ``default_for`` (the
        families whose children run on it when none is chosen) and ``ready``.
    :raises OmnigentError: If the provider config is malformed.
    """
    rows: dict[str, dict[str, object]] = {}
    clis: dict[str, list[str]] = {}
    defaults: dict[str, list[str]] = {}
    for cli, harness in ACCOUNT_CLI_HARNESSES.items():
        for choice in provider_choices(config, harness):
            name = str(choice["name"])
            if name not in rows:
                rows[name] = {
                    "name": name,
                    "kind": choice["kind"],
                    "label": choice["label"],
                    "clis": clis.setdefault(name, []),
                    "default_for": defaults.setdefault(name, []),
                    "ready": choice["ready"],
                }
            clis[name].append(cli)
            if choice["default"]:
                defaults[name].append(cli)
    return list(rows.values())

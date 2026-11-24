"""AWS KMS-backed encryption for integration secrets stored at rest.

Integration credentials (GitHub App tokens today; MCP connector secrets later)
are encrypted before they touch the database. Encryption is delegated to AWS
KMS: the key material never leaves KMS, and the server holds only an IAM
permission to call ``Encrypt``/``Decrypt`` (granted via IRSA — no key or master
secret lives in the process or its environment). Each secret is bound to its
row's identity — ``(workspace_id, user_id, provider, account_id)`` — passed as
the KMS *encryption context*, so a ciphertext can only be decrypted by
presenting the same identity. That is per-user encryption enforced by KMS, not
by a key the server derives, and there is no global-key path.

A deployment selects the key with ``OMNIGENT_CREDENTIAL_KMS_KEY_ID``; unset ⇒
the credential store, and every integration built on it, is disabled. There is
no non-KMS fallback. A server with no AWS identity of its own can name a Unity
Catalog service credential in ``OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL``
to get its AWS credentials from Databricks instead of boto3's default chain. See
``designs/CREDENTIAL_STORE.md``.
"""

from __future__ import annotations

import base64
import logging
import os
from collections.abc import Callable, Mapping
from typing import Any, Protocol, runtime_checkable

_logger = logging.getLogger(__name__)

#: A row's identity, passed as the encryption ``context`` so each
#: ``(workspace, user, provider, account)`` is bound to its own ciphertext.
SecretContext = Mapping[str, str]

#: Names the AWS KMS key (id, ARN, or ``alias/…``) used to encrypt integration
#: secrets. Owned by the credential store, not any one provider, so every
#: "Connect …" integration shares it. Unset ⇒ the store is disabled.
CREDENTIAL_KMS_KEY_ENV_VAR = "OMNIGENT_CREDENTIAL_KMS_KEY_ID"

#: Optional explicit backend selector for the credential store's cipher
#: (``kms`` | ``vault``). Set it to pick a backend per server; its key env var is
#: then required. Unset ⇒ the single configured backend is auto-detected, and
#: configuring more than one without this selector is an error.
CREDENTIAL_CIPHER_ENV_VAR = "OMNIGENT_CREDENTIAL_CIPHER"

#: KMS error codes that mean "this ciphertext can't be read under this identity"
#: — a wrong/rotated key, a mismatched encryption context, or a corrupt blob.
#: These degrade to "reconnect" (``decrypt`` → ``None``); anything else
#: (AccessDenied, disabled key, throttling) is operational and propagates.
_SOFT_FAIL_KMS_CODES = frozenset({"InvalidCiphertextException", "IncorrectKeyException"})

#: Set by Databricks Apps in every app's environment.
_DATABRICKS_APP_NAME_ENV_VAR = "DATABRICKS_APP_NAME"

#: Static AWS keys in the environment, the one default-chain source an App can have.
_STATIC_AWS_CREDENTIAL_ENV_VARS = ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY")

_warned_no_kms_credential_source = False


class SecretTooLargeError(ValueError):
    """The serialized secret exceeds the configured encryption backend limit."""


@runtime_checkable
class SecretCipher(Protocol):
    """Port for encrypting integration secrets at rest.

    The credential store depends on this, not on a concrete backend, so the KMS
    implementation can be swapped (e.g. for GCP/Azure KMS or Vault Transit)
    without a schema change. See ``designs/CREDENTIAL_STORE.md``.

    ``context`` is the row's identity (``workspace``/``user``/``provider``/
    ``account``) and is **required** — every secret is bound to a user, there is
    no unbound/global-key path. Decryption must be given the *same* context; a
    mismatch yields ``None`` (⇒ reconnect), never a wrong plaintext.
    """

    def encrypt(self, plaintext: str, *, context: SecretContext) -> str:
        """Return the ciphertext for *plaintext*, bound to *context*."""
        ...

    def decrypt(self, ciphertext: str, *, context: SecretContext) -> str | None:
        """Return the plaintext, or ``None`` when the ciphertext/context is unusable."""
        ...


def build_kms_secret_cipher() -> KmsSecretCipher | None:
    """Build the AWS KMS cipher from ``OMNIGENT_CREDENTIAL_KMS_KEY_ID``, or ``None``.

    ``None`` when the key is unset — the KMS backend is simply not configured.
    boto3 stays lazy: this only reads env and constructs (no SDK import and no AWS
    call until the first encrypt/decrypt). ``OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL``
    optionally names the Unity Catalog service credential to sign with.
    """
    from omnigent.stores.credential_store.uc_service_credential import (
        CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL_ENV_VAR,
    )

    key_id = os.environ.get(CREDENTIAL_KMS_KEY_ENV_VAR, "").strip()
    if not key_id:
        return None
    service_credential = os.environ.get(CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL_ENV_VAR, "").strip()
    if not service_credential:
        _warn_if_an_app_has_no_kms_credentials()
    return KmsSecretCipher(key_id, uc_service_credential=service_credential or None)


def _warn_if_an_app_has_no_kms_credentials() -> None:
    """Warn once when a Databricks App would build its KMS client from an empty default chain.

    An App has no AWS identity of its own, so without a service credential or
    static keys the store only fails at the first encrypt or decrypt.
    """
    global _warned_no_kms_credential_source
    from omnigent.stores.credential_store.uc_service_credential import (
        CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL_ENV_VAR,
    )

    if (
        _warned_no_kms_credential_source
        or not os.environ.get(_DATABRICKS_APP_NAME_ENV_VAR, "").strip()
    ):
        return
    if all(os.environ.get(name, "").strip() for name in _STATIC_AWS_CREDENTIAL_ENV_VARS):
        return
    _warned_no_kms_credential_source = True
    _logger.warning(
        "%s is set but %s is not, and this Databricks App has no static AWS credentials "
        "in its environment: KMS calls will use boto3's default credential chain, which "
        "usually finds nothing on Databricks Apps, so connecting an account fails. Set %s "
        "to the Unity Catalog service credential that wraps the KMS key's IAM role.",
        CREDENTIAL_KMS_KEY_ENV_VAR,
        CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL_ENV_VAR,
        CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL_ENV_VAR,
    )


def build_secret_cipher() -> SecretCipher | None:
    """Construct the credential store's cipher from deployment config, or ``None``.

    The backend is configurable per server. Set ``OMNIGENT_CREDENTIAL_CIPHER`` to
    choose one explicitly (``kms`` or ``vault``); its key env var
    (``OMNIGENT_CREDENTIAL_KMS_KEY_ID`` / ``OMNIGENT_CREDENTIAL_VAULT_KEY``) is then
    required, and a mismatch raises rather than silently disabling the store. When
    the selector is unset, the single configured backend is auto-detected as a
    zero-config convenience; configuring more than one without a selector is an
    error (no silent precedence), and configuring none disables the store
    (``None`` — the caller decides how to surface that). Adding a backend is a new
    registry entry, not a new branch. See ``designs/CREDENTIAL_STORE.md``.

    The local key file backend (``local``) is the exception to auto-detection: it
    is used only when the selector names it, and never beside a KMS or Vault key,
    so it cannot be reached by accident or as a fallback.
    """
    # hvac / boto3 stay optional: each builder only reads env and constructs, so
    # importing and calling them here pulls no SDK and makes no network call.
    from omnigent.stores.credential_store.local_cipher import (
        CREDENTIAL_LOCAL_KEY_FILE_ENV_VAR,
        build_local_secret_cipher,
    )
    from omnigent.stores.credential_store.vault_cipher import build_vault_secret_cipher

    builders: dict[str, Callable[[], SecretCipher | None]] = {
        "kms": build_kms_secret_cipher,
        "vault": build_vault_secret_cipher,
    }
    # Usable only by name: the key is in the server process, so no auto-detection.
    explicit_only: dict[str, Callable[[], SecretCipher | None]] = {
        "local": build_local_secret_cipher,
    }

    selected = os.environ.get(CREDENTIAL_CIPHER_ENV_VAR, "").strip().lower()
    if selected:
        builder = builders.get(selected) or explicit_only.get(selected)
        if builder is None:
            raise ValueError(
                f"{CREDENTIAL_CIPHER_ENV_VAR}={selected!r} is not a known credential "
                f"backend; expected one of {sorted({**builders, **explicit_only})}."
            )
        if selected in explicit_only:
            others = sorted(name for name, build in builders.items() if build() is not None)
            if others:
                raise ValueError(
                    f"{CREDENTIAL_CIPHER_ENV_VAR}={selected!r} cannot be combined with "
                    f"a configured {' or '.join(others)} key; unset one."
                )
        cipher = builder()
        if cipher is None:
            raise ValueError(
                f"{CREDENTIAL_CIPHER_ENV_VAR}={selected!r} but its key is unset — "
                "set the backend's key env var."
            )
        return cipher

    if os.environ.get(CREDENTIAL_LOCAL_KEY_FILE_ENV_VAR, "").strip():
        raise ValueError(
            f"{CREDENTIAL_LOCAL_KEY_FILE_ENV_VAR} is set, but the local key file is used "
            f"only when {CREDENTIAL_CIPHER_ENV_VAR}=local selects it; it is never "
            "auto-detected."
        )

    # No explicit selector: use the single configured backend, or None if none.
    configured = {name: c for name, build in builders.items() if (c := build()) is not None}
    if len(configured) > 1:
        raise ValueError(
            f"multiple credential backends are configured ({sorted(configured)}); "
            f"set {CREDENTIAL_CIPHER_ENV_VAR} to choose one."
        )
    return next(iter(configured.values()), None)


def _kms_context(context: SecretContext) -> dict[str, str]:
    """Encryption context for a KMS call.

    KMS rejects empty-string encryption-context values, so drop them — done
    consistently on encrypt and decrypt, the binding is unchanged, and the
    remaining fields (workspace/user/provider, plus ``account_id`` only when a
    named account is used) still uniquely identify the row.
    """
    return {k: v for k, v in context.items() if v != ""}


class KmsSecretCipher:
    """:class:`SecretCipher` backed by AWS KMS direct encrypt/decrypt.

    Each secret is a single ``kms:Encrypt`` call under ``key_id`` with the row
    identity as the encryption context; the ciphertext blob is stored base64.
    Serialized secrets must fit the 4096-byte KMS ``Encrypt`` limit. Larger
    credentials require another backend, such as Vault Transit. The KMS client
    is created lazily so importing this module never requires boto3 or AWS
    credentials — only constructing the cipher (which only happens when a key is
    configured) does.

    :param key_id: KMS key id, ARN, or ``alias/…``.
    :param client: Optional pre-built boto3 KMS client (tests inject a fake).
    :param uc_service_credential: Optional Unity Catalog service credential, e.g.
        ``"omnigent-kms"``, whose AWS credentials the client signs with instead
        of boto3's default chain.
    """

    def __init__(
        self,
        key_id: str,
        *,
        client: Any | None = None,
        uc_service_credential: str | None = None,
    ) -> None:
        self._key_id = key_id
        self._client = client
        self._uc_service_credential = uc_service_credential

    @property
    def _kms(self) -> Any:
        if self._client is None:
            try:
                import boto3
            except ImportError as exc:  # pragma: no cover - import guard
                raise ImportError(
                    "The AWS KMS credential backend needs boto3. Install it with "
                    "`pip install 'omnigent[kms]'`."
                ) from exc

            if self._uc_service_credential:
                from omnigent.stores.credential_store.uc_service_credential import (
                    build_kms_client,
                )

                self._client = build_kms_client(self._uc_service_credential)
            else:
                self._client = boto3.client("kms")
        return self._client

    def encrypt(self, plaintext: str, *, context: SecretContext) -> str:
        encoded = plaintext.encode("utf-8")
        if len(encoded) > 4096:
            raise SecretTooLargeError(
                "Credential exceeds the KMS limit of 4096 serialized bytes. "
                "Ask your administrator to configure Vault Transit for larger credentials."
            )
        response = self._kms.encrypt(
            KeyId=self._key_id,
            Plaintext=encoded,
            EncryptionContext=_kms_context(context),
        )
        return base64.b64encode(response["CiphertextBlob"]).decode("ascii")

    def decrypt(self, ciphertext: str, *, context: SecretContext) -> str | None:
        """Return the plaintext for *ciphertext*, or ``None`` if unreadable.

        Returns ``None`` (rather than raising) when the ciphertext was written
        under a different key/context or is corrupt, so a rotated key degrades
        to "reconnect" instead of a 500. Operational failures (access denied,
        disabled key, throttling) propagate — telling the user to reconnect
        wouldn't help and would hide a misconfiguration.
        """
        from botocore.exceptions import ClientError

        try:
            blob = base64.b64decode(ciphertext.encode("ascii"), validate=True)
        except ValueError:
            _logger.warning(
                "secretbox: stored ciphertext is not valid base64 (corrupt) — "
                "the affected integration will read as disconnected until reconnected"
            )
            return None
        try:
            response = self._kms.decrypt(
                CiphertextBlob=blob,
                EncryptionContext=_kms_context(context),
                KeyId=self._key_id,
            )
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code in _SOFT_FAIL_KMS_CODES:
                _logger.warning(
                    "secretbox: KMS could not decrypt (code=%s: wrong key/context or "
                    "corrupt) — the affected integration will read as disconnected "
                    "until reconnected",
                    code,
                )
                return None
            raise
        return response["Plaintext"].decode("utf-8")

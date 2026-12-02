"""Per-harness Databricks model listings for a sandbox that does not exist yet."""

from __future__ import annotations

import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from omnigent.harnesses.pi_native import credentials as pi_credentials
from omnigent.models import databricks_harness_catalog, model_catalog, pi_model_compatibility
from omnigent.models.codex_model_vocabulary import comparable_model_id
from omnigent.models.databricks_harness_catalog import (
    NoServableModels,
    databricks_harness_model_options,
)
from omnigent.models.databricks_model_discovery import discover_databricks_claude_catalog
from omnigent.models.databricks_model_labels import (
    databricks_model_display_name,
    databricks_model_family,
)
from omnigent.models.model_catalog import ModelEntry
from omnigent.models.model_metadata import ModelCapability, ModelMetadata

WORKSPACE = "https://workspace.example.com"

CHAT = ["mlflow/v1/chat/completions"]
#: A workspace's model services: frontier, open and non-chat models.
SERVICES: list[dict[str, Any]] = [
    {"name": "model-services/system.ai.claude-opus-5-5", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.claude-opus-4-8", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.claude-sonnet-5-5", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.claude-haiku-4-5", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.claude-fable-1", "supported_api_types": CHAT},
    {
        "name": "model-services/system.ai.gpt-5-6-sol",
        "supported_api_types": [*CHAT, "codex/v1/responses"],
    },
    {"name": "model-services/system.ai.gpt-5-5", "supported_api_types": ["codex/v1/responses"]},
    {"name": "model-services/system.ai.kimi-k3", "supported_api_types": ["codex/v1/responses"]},
    {"name": "model-services/system.ai.glm-5-2", "supported_api_types": ["codex/v1/responses"]},
    {
        "name": "model-services/system.ai.gpt-5-4-mini",
        "supported_api_types": ["codex/v1/responses"],
    },
    {"name": "model-services/system.ai.gemini-3-1-pro", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.meta-llama-3-3-70b-instruct", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.llama-4-maverick", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.qwen3-next-80b-a3b-instruct", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.gemma-3-12b", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.deepseek-v4", "supported_api_types": CHAT},
    {"name": "model-services/system.ai.gpt-oss-120b", "supported_api_types": CHAT},
    {
        "name": "model-services/system.ai.gte-large-en",
        "supported_api_types": ["mlflow/v1/embeddings"],
    },
]
ENDPOINTS: list[dict[str, Any]] = [
    # Foundation endpoints are the model services above, never listed twice.
    {"name": "databricks-meta-llama-3-3-70b-instruct", "task": "llm/v1/chat"},
    {"name": "team-llama-finetune", "task": "llm/v1/chat", "state": {"ready": "READY"}},
    {"name": "team-completions-only", "task": "llm/v1/completions"},
    {"name": "team-embeddings", "task": "llm/v1/embeddings"},
    {"name": "team-not-ready", "task": "llm/v1/chat", "state": {"ready": "NOT_READY"}},
]


def _transport(
    services: list[dict[str, Any]] = SERVICES,
    endpoints: list[dict[str, Any]] | None = ENDPOINTS,
    *,
    services_status: int = 200,
) -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer owner-token"
        if request.url.path == "/api/2.1/unity-catalog/model-services":
            return httpx.Response(services_status, json={"model_services": services})
        if request.url.path == "/ai-gateway/anthropic/v1/models":
            return httpx.Response(200, json={"data": []})
        if request.url.path == "/api/2.0/serving-endpoints" and endpoints is not None:
            return httpx.Response(200, json={"endpoints": endpoints})
        return httpx.Response(503)

    return httpx.MockTransport(handle)


#: What Codex's own ``model/list`` reports, as the runner's catalog does: no
#: GLM (routing-only) and no ``gpt-5.4-mini``, and a model the workspace lacks.
CODEX_PICKER: list[dict[str, Any]] = [
    {"id": "gpt-6.1-sol", "model": "gpt-6.1-sol", "displayName": "GPT-6.1 Sol"},
    {"id": "gpt-5.6-sol", "model": "gpt-5.6-sol", "displayName": "gpt-5.6-sol"},
    {"id": "gpt-5.5", "model": "gpt-5.5", "displayName": "gpt-5.5", "isDefault": True},
]


def _found(rows: list[dict[str, Any]], pick: str) -> bool:
    """Whether the launch check would keep *pick* (``findNativeModelOption``)."""
    target = comparable_model_id(pick)
    return any(
        pick in (row.get("id"), row.get("model"))
        or target
        in (comparable_model_id(str(row.get("id"))), comparable_model_id(str(row.get("model"))))
        for row in rows
    )


@pytest.fixture(autouse=True)
def _offline_catalog_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    """MLflow metadata says Gemma cannot call tools; nothing reaches the network."""
    gemma = ModelEntry(
        id="databricks-gemma-3-12b",
        family="other",
        metadata=ModelMetadata(unsupported_capabilities=frozenset({ModelCapability.TOOL_USE})),
    )
    monkeypatch.setattr(model_catalog, "catalog_model_entries", lambda _provider: (gemma,))
    monkeypatch.setattr(databricks_harness_catalog, "_codex_picker_rows", lambda: CODEX_PICKER)
    monkeypatch.setattr(
        pi_model_compatibility, "_pi_catalog_metadata", lambda _id: ModelMetadata()
    )


def _ids(harness: str, **kwargs: Any) -> list[str]:
    rows = databricks_harness_model_options(
        harness, WORKSPACE, "owner-token", transport=_transport(**kwargs)
    )
    assert rows is not None
    return [str(row["id"]) for row in rows]


def test_claude_native_lists_its_alias_pins_in_their_launch_spelling() -> None:
    """Claude Code pins Opus, Sonnet and Haiku; Fable is opt-in, so not offered."""
    assert _ids("claude-native") == [
        "system.ai.claude-opus-5-5[1m]",
        "system.ai.claude-sonnet-5-5[1m]",
        "system.ai.claude-haiku-4-5",
    ]


@pytest.mark.parametrize("fable_enabled", [False, True])
def test_claude_native_preview_ids_are_in_the_launched_picker(fable_enabled: bool) -> None:
    """Each row is one the sandbox's alias picker keeps, Fable opted in or not."""
    from omnigent.harnesses.claude_native import main as claude_native

    families = discover_databricks_claude_catalog(
        WORKSPACE, "owner-token", transport=_transport()
    ).families
    if not fable_enabled:
        families.pop("fable", None)
    # The launch pins each served family's alias, as a Databricks profile launch does.
    env = {f"ANTHROPIC_DEFAULT_{tier.upper()}_MODEL": model for tier, model in families.items()}
    config = SimpleNamespace(env=env, model=None, subscription_auth=False)
    launched = claude_native.claude_native_model_options(config)  # type: ignore[arg-type]
    preview = _ids("claude-native")
    assert preview and all(_found(launched, pick) for pick in preview)


def test_claude_sdk_lists_every_served_claude_model() -> None:
    assert _ids("claude-sdk") == [
        "system.ai.claude-opus-5-5",
        "system.ai.claude-opus-4-8",
        "system.ai.claude-sonnet-5-5",
        "system.ai.claude-haiku-4-5",
        "system.ai.claude-fable-1",
    ]


def test_codex_native_lists_what_codex_offers_and_the_workspace_serves() -> None:
    """GLM (routing-only) and a served model Codex does not carry are left out."""
    rows = databricks_harness_model_options(
        "native-codex", WORKSPACE, "owner-token", transport=_transport()
    )
    assert rows == [
        {"id": "gpt-5.6-sol", "model": "gpt-5.6-sol", "displayName": "gpt-5.6-sol"},
        {"id": "gpt-5.5", "model": "gpt-5.5", "displayName": "gpt-5.5"},
    ]
    assert all(_found(CODEX_PICKER, str(row["id"])) for row in rows)


def test_codex_native_lists_nothing_without_a_codex_to_ask(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No rows, but the error says what the workspace serves."""
    monkeypatch.setattr(databricks_harness_catalog, "_codex_picker_rows", list)
    with pytest.raises(databricks_harness_catalog.NoHarnessCatalog) as raised:
        databricks_harness_model_options(
            "codex-native", WORKSPACE, "owner-token", transport=_transport()
        )
    served = {comparable_model_id(model) for model in raised.value.served}
    assert {"gpt-5-6-sol", "gpt-5-5"} <= served


def test_pi_native_lists_frontier_then_open_models_by_family() -> None:
    """Pi's rows carry its provider ids; unusable models are left out."""
    rows = databricks_harness_model_options(
        "pi-native", WORKSPACE, "owner-token", transport=_transport()
    )
    assert rows is not None
    assert [row["id"] for row in rows] == [
        "omnigent/system.ai.claude-opus-5-5",
        "omnigent/system.ai.claude-opus-4-8",
        "omnigent/system.ai.claude-sonnet-5-5",
        "omnigent/system.ai.claude-haiku-4-5",
        "omnigent/system.ai.claude-fable-1",
        "omnigent-openai/system.ai.gpt-5-6-sol",
        "omnigent-openai/system.ai.gpt-5-5",
        "omnigent-openai/system.ai.gpt-5-4-mini",
        "omnigent-mlflow/system.ai.gemini-3-1-pro",
        "omnigent-mlflow/system.ai.deepseek-v4",
        "omnigent-openai/system.ai.glm-5-2",
        "omnigent-openai/system.ai.kimi-k3",
        "omnigent-mlflow/system.ai.llama-4-maverick",
        "omnigent-mlflow/system.ai.meta-llama-3-3-70b-instruct",
        "omnigent-openai/system.ai.qwen3-next-80b-a3b-instruct",
        "omnigent-completions/team-llama-finetune",
    ]
    labels = {row["id"]: row["displayName"] for row in rows}
    assert labels["omnigent-mlflow/system.ai.meta-llama-3-3-70b-instruct"] == (
        "Meta Llama 3.3 70B Instruct"
    )
    assert labels["omnigent-completions/team-llama-finetune"] == "team-llama-finetune"
    assert all(row["model"] == row["id"] for row in rows)


def test_pi_native_preview_ids_match_the_launched_picker(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every preview id is a value Pi's own picker reports for the same workspace."""
    preview = databricks_harness_model_options(
        "pi-native", WORKSPACE, "owner-token", transport=_transport()
    )
    lists = pi_credentials.list_databricks_pi_models(
        WORKSPACE, "owner-token", transport=_transport()
    )
    monkeypatch.setattr(pi_credentials, "_fetch_pi_model_lists", lambda *_: lists)
    monkeypatch.setattr(
        "omnigent.inner.databricks_executor._read_databrickscfg_host", lambda _p: WORKSPACE
    )
    monkeypatch.setattr(
        pi_credentials,
        "resolve_databricks_workspace",
        lambda _p: type("Creds", (), {"host": WORKSPACE, "token": "owner-token"})(),
    )
    from omnigent.onboarding.provider_config import DATABRICKS_KIND, ProviderEntry

    entry = ProviderEntry(name="databricks", kind=DATABRICKS_KIND, profile="omnigent")
    provider = pi_credentials._databricks_pi_provider(entry, model="system.ai.claude-opus-5-5")
    assert provider is not None
    monkeypatch.setattr(pi_credentials, "resolve_pi_native_provider", lambda **_: provider)
    launched = {row["id"]: row["displayName"] for row in pi_credentials.pi_native_model_options()}
    assert preview is not None
    assert {row["id"]: row["displayName"] for row in preview} == launched


def test_pi_native_keeps_endpoints_out_when_their_listing_fails(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Serving endpoints are an optional extra; model services still list."""
    caplog.set_level(logging.DEBUG)
    ids = _ids("pi-native", endpoints=None)
    assert "HTTPStatusError" in caplog.text and "workspace.example.com" not in caplog.text
    assert "omnigent-completions/team-llama-finetune" not in ids
    assert "omnigent/system.ai.claude-opus-5-5" in ids


@pytest.mark.parametrize(
    ("harness", "message"),
    [
        ("claude-native", "no Claude models"),
        ("claude-sdk", "no Claude models"),
        ("codex-native", "no Codex models"),
    ],
)
def test_an_answered_listing_without_a_usable_model_is_certain(harness: str, message: str) -> None:
    only_llama = [s for s in SERVICES if "llama-4" in s["name"]]
    with pytest.raises(NoServableModels, match=message):
        databricks_harness_model_options(
            harness, WORKSPACE, "owner-token", transport=_transport(only_llama)
        )


def test_pi_native_empty_listing_stays_advisory() -> None:
    assert _ids("pi-native", services=[], endpoints=[]) == []


@pytest.mark.parametrize("harness", ["claude-native", "codex-native", "pi-native"])
def test_a_failed_listing_raises(harness: str) -> None:
    with pytest.raises(httpx.HTTPError):
        databricks_harness_model_options(
            harness, WORKSPACE, "owner-token", transport=_transport(services_status=503)
        )


@pytest.mark.parametrize(
    "harness", ["cursor-native", "opencode-native", "codex", "pi", "antigravity-native"]
)
def test_harnesses_without_a_listing_get_none(harness: str) -> None:
    assert (
        databricks_harness_model_options(harness, WORKSPACE, "owner-token", transport=_transport())
        is None
    )


@pytest.mark.parametrize(
    ("model_id", "family", "label"),
    [
        ("system.ai.claude-opus-5-5[1m]", "Claude", "Claude Opus 5.5 (1M context)"),
        ("system.ai.gpt-5-6-sol", "GPT", "GPT-5.6 Sol"),
        ("system.ai.gpt-oss-120b", "GPT-OSS", "GPT OSS 120B"),
        ("system.ai.kimi-k2-7-code", "Kimi", "Kimi K2.7 Code"),
        ("system.ai.gemma-3-12b", "Gemma", "Gemma 3 12B"),
        ("databricks-deepseek-v4", "DeepSeek", "DeepSeek V4"),
        ("system.ai.unknown-model", "Other", "Unknown Model"),
        ("team-endpoint", "Serving endpoints", "team-endpoint"),
    ],
)
def test_labels_and_families(model_id: str, family: str, label: str) -> None:
    assert databricks_model_family(model_id) == family
    assert databricks_model_display_name(model_id) == label

"""Admin roster routes: list users with their admin source, promote and demote.

The router is mounted on a bare app with header auth for the route rules (the
provider Databricks Apps and other SSO proxies use), and once through a full
accounts-mode ``create_app`` and once with OIDC session JWTs to show the same
routes serve those providers.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from omnigent.server.admin_list import AdminList
from omnigent.server.auth import UnifiedAuthProvider, delegated_path_allowed
from omnigent.server.oidc import mint_session_cookie
from omnigent.server.routes.admin_roster import create_admin_roster_router
from omnigent.stores.permission_store import AdminChange
from omnigent.stores.permission_store.sqlalchemy_store import SqlAlchemyPermissionStore
from tests.server.test_accounts import _build_accounts_app, _login
from tests.server.test_oidc_admin_users import _oidc_config

_HEADER = "X-Forwarded-Email"


def _as(user_id: str) -> dict[str, str]:
    return {_HEADER: user_id}


@pytest.fixture
def store(db_uri: str) -> SqlAlchemyPermissionStore:
    return SqlAlchemyPermissionStore(db_uri)


def _header_client(store: SqlAlchemyPermissionStore, admin_list: AdminList) -> TestClient:
    provider = UnifiedAuthProvider(source="header", local_single_user=False, header_name=_HEADER)
    app = FastAPI()
    app.include_router(create_admin_roster_router(provider, store, admin_list), prefix="/v1")
    return TestClient(app)


@pytest.fixture
def roster(tmp_path: Path) -> AdminList:
    """Config lists the bootstrap admin; the admins file is empty."""
    (tmp_path / "admins").write_text("")
    return AdminList(tmp_path / "admins", extra=frozenset({"boot@example.com", "group:ops"}))


@pytest.fixture
def header_client(store: SqlAlchemyPermissionStore, roster: AdminList) -> Iterator[TestClient]:
    store.ensure_user("boot@example.com", is_admin=True)
    store.ensure_user("db-admin@example.com", is_admin=True)
    store.ensure_user("member@example.com")
    store.ensure_user("local", is_admin=True)  # reserved sentinel, never listed or counted
    with _header_client(store, roster) as client:
        yield client


def test_list_reports_each_users_admin_source(header_client: TestClient) -> None:
    response = header_client.get("/v1/admin/users", headers=_as("db-admin@example.com"))

    assert response.status_code == 200, response.text
    body = response.json()
    assert [(u["id"], u["kind"], u["is_admin"], u["admin_source"]) for u in body["users"]] == [
        ("boot@example.com", "user", True, "config"),
        ("db-admin@example.com", "user", True, "database"),
        ("member@example.com", "user", False, None),
    ]
    assert body["ignored_admin_entries"] == ["group:ops"]


def test_non_admin_and_anonymous_callers_are_refused(header_client: TestClient) -> None:
    assert header_client.get("/v1/admin/users").status_code == 401
    member = _as("member@example.com")
    assert header_client.get("/v1/admin/users", headers=member).status_code == 403
    response = header_client.put(
        "/v1/admin/users/member@example.com/admin", json={"is_admin": True}, headers=member
    )
    assert response.status_code == 403


def test_admin_promotes_and_demotes_a_known_user(
    header_client: TestClient, store: SqlAlchemyPermissionStore
) -> None:
    admin = _as("db-admin@example.com")
    url = "/v1/admin/users/member@example.com/admin"

    promoted = header_client.put(url, json={"is_admin": True}, headers=admin)
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["admin_source"] == "database"
    assert store.is_admin("member@example.com")

    demoted = header_client.put(url, json={"is_admin": False}, headers=admin)
    assert demoted.status_code == 200, demoted.text
    assert demoted.json()["is_admin"] is False
    assert not store.is_admin("member@example.com")


def test_promoting_an_unknown_user_asks_them_to_open_the_app(header_client: TestClient) -> None:
    response = header_client.put(
        "/v1/admin/users/new@example.com/admin",
        json={"is_admin": True},
        headers=_as("db-admin@example.com"),
    )

    assert response.status_code == 404
    assert response.json()["reason"] == "unknown_user"
    assert "open it once" in response.json()["error"]


def test_config_admin_cannot_be_demoted_here(
    header_client: TestClient, store: SqlAlchemyPermissionStore
) -> None:
    response = header_client.put(
        "/v1/admin/users/boot@example.com/admin",
        json={"is_admin": False},
        headers=_as("db-admin@example.com"),
    )

    assert response.status_code == 409
    assert response.json()["reason"] == "config_admin"
    assert store.is_admin("boot@example.com")


def test_last_admin_cannot_be_demoted_even_by_themselves(
    store: SqlAlchemyPermissionStore, tmp_path: Path
) -> None:
    store.ensure_user("solo@example.com", is_admin=True)
    store.ensure_user("member@example.com")
    store.ensure_user("local", is_admin=True)  # the sentinel does not count as another admin
    with _header_client(store, AdminList(tmp_path / "absent")) as client:
        response = client.put(
            "/v1/admin/users/solo@example.com/admin",
            json={"is_admin": False},
            headers=_as("solo@example.com"),
        )

    assert response.status_code == 409
    assert response.json()["reason"] == "last_admin"
    assert "last admin" in response.json()["error"]
    assert store.is_admin("solo@example.com")


def test_an_admin_may_demote_themselves_while_another_admin_remains(
    header_client: TestClient, store: SqlAlchemyPermissionStore
) -> None:
    me = _as("db-admin@example.com")
    response = header_client.put(
        "/v1/admin/users/db-admin@example.com/admin", json={"is_admin": False}, headers=me
    )

    assert response.status_code == 200, response.text
    assert not store.is_admin("db-admin@example.com")
    assert header_client.get("/v1/admin/users", headers=me).status_code == 403


def test_change_admin_reports_each_outcome(store: SqlAlchemyPermissionStore) -> None:
    store.ensure_user("a@example.com", is_admin=True)
    store.ensure_user("b@example.com")

    assert store.change_admin("nobody@example.com", True) is AdminChange.NOT_FOUND
    assert store.change_admin("local", True) is AdminChange.NOT_FOUND
    assert store.change_admin("a@example.com", True) is AdminChange.UNCHANGED
    assert store.change_admin("a@example.com", False) is AdminChange.LAST_ADMIN
    assert store.change_admin("b@example.com", True) is AdminChange.CHANGED
    assert store.change_admin("a@example.com", False) is AdminChange.CHANGED
    assert store.change_admin("b@example.com", False) is AdminChange.LAST_ADMIN


def test_delegated_tokens_cannot_reach_the_roster_routes() -> None:
    assert not delegated_path_allowed("/v1/admin/users")
    assert not delegated_path_allowed("/v1/admin/users/alice/admin")


def test_oidc_session_reaches_the_same_routes(
    store: SqlAlchemyPermissionStore, tmp_path: Path
) -> None:
    store.ensure_user("admin@example.com", is_admin=True)
    store.ensure_user("member@example.com")
    config = _oidc_config()
    provider = UnifiedAuthProvider(source="oidc", oidc_config=config)
    app = FastAPI()
    app.include_router(
        create_admin_roster_router(provider, store, AdminList(tmp_path / "absent")), prefix="/v1"
    )
    token = mint_session_cookie(
        user_id="admin@example.com",
        cookie_secret=config.cookie_secret,
        ttl_hours=8,
        provider="oidc",
    )
    with TestClient(app) as client:
        client.headers["Authorization"] = f"Bearer {token}"
        response = client.put("/v1/admin/users/member@example.com/admin", json={"is_admin": True})

    assert response.status_code == 200, response.text
    assert store.is_admin("member@example.com")


def test_accounts_app_mounts_the_roster_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    builder = _build_accounts_app(tmp_path, monkeypatch, init_admin_password="admin-pw-12345")
    client = next(builder)
    try:
        admin = _login(client, "admin", "admin-pw-12345")
        invite = admin.post("/auth/invite", json={}).json()["token"]
        registered = TestClient(client.app).post(
            "/auth/register",
            json={"invite": invite, "username": "alice", "password": "alice-pw-1234"},
        )
        assert registered.status_code == 200, registered.text

        promoted = admin.put("/v1/admin/users/alice/admin", json={"is_admin": True})
        assert promoted.status_code == 200, promoted.text

        listed = admin.get("/v1/admin/users").json()["users"]
        assert {(u["id"], u["admin_source"], u["has_password"]) for u in listed} == {
            ("admin", "database", True),
            ("alice", "database", True),
        }
    finally:
        builder.close()

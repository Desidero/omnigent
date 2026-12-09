"""The ``/v1/spaces`` routes' main scenarios, run unchanged on the database space store.

The scenarios are imported from ``test_spaces_routes``; this module's ``stores`` fixture
gives them a :class:`SqlSpaceStore` on the test database instead of the file store.
"""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace

import pytest

from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.space_store.sql import SqlSpaceStore
from tests.server.routes.test_spaces_routes import (  # noqa: F401 — the scenarios and their fixture
    ALICE,
    BOB,
    client,
    test_a_viewer_copies_a_shared_space_with_its_data,
    test_an_owner_builds_publishes_and_uses_a_space,
    test_deleting_a_space_deletes_who_it_was_shared_with,
    test_sharing_follows_the_grant_levels,
)
from tests.spaces.grant_store import SpaceGrantStore
from tests.stores.test_space_store_sql import clear_sql_spaces

pytestmark = pytest.mark.asyncio


@pytest.fixture()
def stores(db_uri: str) -> Iterator[SimpleNamespace]:
    permissions = SpaceGrantStore(db_uri)
    for user in (ALICE, BOB):
        permissions.ensure_user(user)
    spaces = SqlSpaceStore(db_uri)
    yield SimpleNamespace(
        db_uri=db_uri,
        conversations=SqlAlchemyConversationStore(db_uri),
        permissions=permissions,
        spaces=spaces,
    )
    clear_sql_spaces(spaces)

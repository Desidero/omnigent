"""keep when each person last saw an item's thread

Revision ID: open_items0004
Revises: open_items0003

One row per person and item, so the web can mark the agent's replies a
person has not seen yet, on every device they use.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from omnigent.db.db_models import Uuid16
from omnigent.db.side_schemas import migration_schema

revision: str = "open_items0004"
down_revision: str | None = "open_items0003"
branch_labels: str | None = None
depends_on: str | None = None

_SQLITE_FAMILY = frozenset({"sqlite", "cloudflare_d1"})
# SQLite enforces neither declared lengths nor types; these bound what it stores.
_SQLITE_CHECKS: tuple[tuple[str, str], ...] = (
    ("length(CAST(user_id AS BLOB)) <= 512", "ck_open_items_reads_user_id_bytes"),
    ("typeof(seen_at) = 'integer'", "ck_open_items_reads_seen_at_integer"),
)


def _sqlite_checks() -> list[sa.CheckConstraint]:
    if op.get_bind().dialect.name not in _SQLITE_FAMILY:
        return []
    return [sa.CheckConstraint(expr, name=name) for expr, name in _SQLITE_CHECKS]


def upgrade() -> None:
    op.create_table(
        "open_items_reads",
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", Uuid16(), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("kind", sa.SmallInteger(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("seen_at", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "conversation_id",
            "user_id",
            "kind",
            "number",
            name="pk_open_items_reads",
        ),
        *_sqlite_checks(),
        schema=migration_schema(),
    )


def downgrade() -> None:
    op.drop_table("open_items_reads", schema=migration_schema())

"""create the space store tables

Revision ID: spaces0001
Revises:
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from omnigent.db.db_models import Uuid16
from omnigent.db.side_schemas import migration_schema

revision: str = "spaces0001"
down_revision: str | None = None
branch_labels: str | None = None
depends_on: str | None = None

_CHUNK_BYTES = 16_000
_SQLITE_FAMILY = frozenset({"sqlite"})


def _name(length: int) -> sa.String:
    # Code-point order, as the file store sorts names; SQLite's default is already that.
    return sa.String(length).with_variant(sa.String(length, collation="C"), "postgresql")


def _sqlite_checks(*checks: tuple[str, str]) -> list[sa.CheckConstraint]:
    # SQLite enforces neither declared lengths nor types; these bound what it stores.
    if op.get_bind().dialect.name not in _SQLITE_FAMILY:
        return []
    return [sa.CheckConstraint(expression, name=name) for expression, name in checks]


def upgrade() -> None:
    schema = migration_schema()
    op.create_table(
        "spaces_spaces",
        sa.Column("space_id", _name(64), nullable=False),
        sa.Column("owner_key", _name(32), nullable=False),
        sa.Column("owner_id", sa.String(1024), nullable=False),
        sa.Column("owner_registration", sa.String(255), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("created_at_us", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("space_id", name="pk_spaces_spaces"),
        *_sqlite_checks(
            ("length(CAST(owner_id AS BLOB)) <= 4096", "ck_spaces_spaces_owner_id_bytes"),
            (
                "owner_registration IS NULL OR length(CAST(owner_registration AS BLOB)) <= 1020",
                "ck_spaces_spaces_owner_registration_bytes",
            ),
            ("length(CAST(name AS BLOB)) <= 480", "ck_spaces_spaces_name_bytes"),
        ),
        schema=schema,
    )
    op.create_index(
        "ix_spaces_spaces_owner",
        "spaces_spaces",
        ["owner_key", "created_at_us", "space_id"],
        schema=schema,
    )
    op.create_table(
        "spaces_entries",
        sa.Column("parent_id", Uuid16(), nullable=False),
        sa.Column("name", _name(255), nullable=False),
        sa.Column("entry_id", Uuid16(), nullable=False),
        sa.Column("is_dir", sa.Boolean(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("parent_id", "name", name="pk_spaces_entries"),
        *_sqlite_checks(("length(CAST(name AS BLOB)) <= 1020", "ck_spaces_entries_name_bytes")),
        schema=schema,
    )
    op.create_table(
        "spaces_chunks",
        sa.Column("file_id", Uuid16(), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        # BYTEA or BLOB; the application cuts every piece to the cap.
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.PrimaryKeyConstraint("file_id", "seq", name="pk_spaces_chunks"),
        *_sqlite_checks(
            (f"length(data) <= {_CHUNK_BYTES}", "ck_spaces_chunks_data_bytes"),
        ),
        schema=schema,
    )
    op.create_table(
        "spaces_trash",
        sa.Column("dir_id", Uuid16(), nullable=False),
        sa.PrimaryKeyConstraint("dir_id", name="pk_spaces_trash"),
        schema=schema,
    )


def downgrade() -> None:
    schema = migration_schema()
    op.drop_table("spaces_trash", schema=schema)
    op.drop_table("spaces_chunks", schema=schema)
    op.drop_table("spaces_entries", schema=schema)
    op.drop_index("ix_spaces_spaces_owner", "spaces_spaces", schema=schema)
    op.drop_table("spaces_spaces", schema=schema)

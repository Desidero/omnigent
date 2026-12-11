"""create automation compaction windows

Revision ID: task_compact0001
Revises:
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from omnigent.db.db_models import Uuid16
from omnigent.db.side_schemas import migration_schema

revision: str = "task_compact0001"
down_revision: str | None = None
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "task_compact_windows",
        sa.Column("workspace_id", sa.BigInteger(), nullable=False),
        sa.Column("scheduled_task_id", Uuid16(), nullable=False),
        sa.Column("compact_window_tokens", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint(
            "workspace_id", "scheduled_task_id", name="pk_task_compact_windows"
        ),
        schema=migration_schema(),
    )


def downgrade() -> None:
    op.drop_table("task_compact_windows", schema=migration_schema())

"""Add a Claude Code auto-compact window to scheduled tasks.

Revision ID: 93ed3cb727b5
Revises: oe1a2b3c4d5f

``scheduled_tasks.compact_window_tokens`` is the context size, in tokens, at
which Claude Code compacts automatically in the Claude sessions a task starts
or continues. It is nullable with no default or backfill: ``NULL`` keeps
Claude Code's own window, which is how every task runs today.

Additive and unused by earlier releases, so this schema can ship before the
application code that reads it. An older server that starts after the
migration refuses the database revision it doesn't know. For rollback, stop
every server that has this migration, downgrade to ``oe1a2b3c4d5f`` with one
of their builds, then start the older release. The downgrade drops the column
and every saved window with it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "93ed3cb727b5"
down_revision: str | None = "oe1a2b3c4d5f"
branch_labels: tuple[str, ...] | None = None
depends_on: tuple[str, ...] | None = None


def upgrade() -> None:
    """Add the window, leaving every existing task on Claude Code's own window."""
    with op.batch_alter_table("scheduled_tasks") as batch:
        batch.add_column(sa.Column("compact_window_tokens", sa.Integer(), nullable=True))


def downgrade() -> None:
    """Drop the window."""
    with op.batch_alter_table("scheduled_tasks") as batch:
        batch.drop_column("compact_window_tokens")

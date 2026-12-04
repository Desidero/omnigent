"""keep when the agent last replied to each item, in plain

Revision ID: open_items0005
Revises: open_items0004

Replies live in the item's outcome, which a deployment may encrypt, so SQL
cannot see when the agent last replied. A plain column lets the server count,
across sessions, the threads with agent replies a person has not read. The
upgrade fills it from the stored replies, and records each person's own
replies as reads, as new replies now do. Outcomes it cannot open (encrypted,
with no cipher at hand) keep a null until the agent's next reply.
"""

from __future__ import annotations

import logging
from typing import Any

import sqlalchemy as sa
from alembic import op

from omnigent.db.envelope import open_envelope
from omnigent.db.side_schemas import migration_schema

revision: str = "open_items0005"
down_revision: str | None = "open_items0004"
branch_labels: str | None = None
depends_on: str | None = None

_logger = logging.getLogger(__name__)
# Who replied in single-user mode, as the server records reads.
_LOCAL_READER = "local"


def _entries() -> sa.TableClause:
    return sa.table(
        "open_items_entries",
        sa.column("workspace_id", sa.BigInteger()),
        sa.column("conversation_id", sa.LargeBinary()),
        sa.column("kind", sa.SmallInteger()),
        sa.column("number", sa.Integer()),
        sa.column("outcome", sa.LargeBinary()),
        sa.column("last_agent_reply_at", sa.BigInteger()),
        schema=migration_schema(),
    )


def _reads() -> sa.TableClause:
    return sa.table(
        "open_items_reads",
        sa.column("workspace_id", sa.BigInteger()),
        sa.column("conversation_id", sa.LargeBinary()),
        sa.column("user_id", sa.String(128)),
        sa.column("kind", sa.SmallInteger()),
        sa.column("number", sa.Integer()),
        sa.column("seen_at", sa.BigInteger()),
        schema=migration_schema(),
    )


def _replies(outcome: Any) -> list[dict[str, Any]] | None:
    # Without its cipher, or with one that fails, an outcome stays unfilled:
    # a failed backfill must not block the upgrade.
    try:
        value = open_envelope(outcome)
    except Exception:  # noqa: BLE001
        return None
    replies = value.get("replies") if isinstance(value, dict) else None
    return [reply for reply in replies or [] if isinstance(reply, dict)]


def _backfill() -> None:
    bind = op.get_bind()
    entries, reads = _entries(), _reads()
    agent_at: list[tuple[tuple[Any, ...], int]] = []
    own_at: dict[tuple[Any, ...], int] = {}
    unreadable = 0
    rows = bind.execute(
        sa.select(
            entries.c.workspace_id,
            entries.c.conversation_id,
            entries.c.kind,
            entries.c.number,
            entries.c.outcome,
        ).where(entries.c.outcome.is_not(None))
    )
    for workspace_id, conversation_id, kind, number, outcome in rows:
        replies = _replies(outcome)
        if replies is None:
            unreadable += 1
            continue
        key = (workspace_id, bytes(conversation_id), kind, number)
        agent = [r["at"] for r in replies if r.get("author") == "agent" and _is_time(r.get("at"))]
        if agent:
            agent_at.append((key, max(agent)))
        for reply in replies:
            if reply.get("author") != "user" or not _is_time(reply.get("at")):
                continue
            reader = reply.get("by") or _LOCAL_READER
            read_key = (*key, reader)
            own_at[read_key] = max(own_at.get(read_key, 0), reply["at"])
    for (workspace_id, conversation_id, kind, number), at in agent_at:
        bind.execute(
            sa.update(entries)
            .where(
                entries.c.workspace_id == workspace_id,
                entries.c.conversation_id == conversation_id,
                entries.c.kind == kind,
                entries.c.number == number,
            )
            .values(last_agent_reply_at=at)
        )
    for (workspace_id, conversation_id, kind, number, reader), at in own_at.items():
        where = (
            reads.c.workspace_id == workspace_id,
            reads.c.conversation_id == conversation_id,
            reads.c.user_id == reader,
            reads.c.kind == kind,
            reads.c.number == number,
        )
        seen = bind.execute(sa.select(reads.c.seen_at).where(*where)).scalar_one_or_none()
        if seen is None:
            bind.execute(
                sa.insert(reads).values(
                    workspace_id=workspace_id,
                    conversation_id=conversation_id,
                    user_id=reader,
                    kind=kind,
                    number=number,
                    seen_at=at,
                )
            )
        elif seen < at:
            bind.execute(sa.update(reads).where(*where).values(seen_at=at))
    if unreadable:
        _logger.info("open_items0005: left %d items it could not open unfilled", unreadable)


def _is_time(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def upgrade() -> None:
    op.add_column(
        "open_items_entries",
        sa.Column("last_agent_reply_at", sa.BigInteger(), nullable=True),
        schema=migration_schema(),
    )
    _backfill()


def downgrade() -> None:
    op.drop_column("open_items_entries", "last_agent_reply_at", schema=migration_schema())

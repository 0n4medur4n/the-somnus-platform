"""Kids funnel tables (paediatric protocol v0.4).

Revision ID: c4d8e1a07b62
Revises: 5b2e9c41a7d3
Create Date: 2026-12-17 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c4d8e1a07b62"
down_revision: str | Sequence[str] | None = "b4d2f6a8c1e3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "kids_sessions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=True),
        sa.Column("consent_given", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("content_version", sa.String(length=32), nullable=False),
        sa.Column("content_sha256", sa.String(length=64), nullable=False),
        sa.Column("revision", sa.Integer(), server_default="0", nullable=False),
        sa.Column("locale", sa.String(length=8), nullable=False),
        sa.Column("narrative", sa.Text(), nullable=True),
        sa.Column("narrative_done", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("pending_json", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_kids_sessions_owner_id", "kids_sessions", ["owner_id"])
    op.create_table(
        "kids_answers",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("question_id", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("value_json", sa.Text(), nullable=True),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["session_id"], ["kids_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_kids_answers_session_id", "kids_answers", ["session_id"])


def downgrade() -> None:
    """Downgrade schema."""
    # Dropping the table takes its index and its foreign key with it. MySQL
    # refuses to drop the session index while the foreign key still needs it.
    op.drop_table("kids_answers")
    op.drop_table("kids_sessions")

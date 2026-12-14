"""The place a v2 interview is held from: country and region codes (ADR 0033)

The edge reads them from the connection's IP when the interview starts; the IP
itself is never sent or stored. Both nullable: an interview started before this
migration has no place and keeps Spain's emergency numbers. Reversible: the
downgrade drops both columns.

Revision ID: b4d2f6a8c1e3
Revises: 8e1f2a6c9d47
Create Date: 2026-12-06 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b4d2f6a8c1e3"
down_revision: str | Sequence[str] | None = "8e1f2a6c9d47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("funnel_sessions", sa.Column("country", sa.String(length=2), nullable=True))
    op.add_column("funnel_sessions", sa.Column("region", sa.String(length=8), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("funnel_sessions", "region")
    op.drop_column("funnel_sessions", "country")

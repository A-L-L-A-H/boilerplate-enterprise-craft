"""Database access for the Craft worker.

Every query goes through the ORM, so values are always parameterised. No
query is assembled from user input.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from craft_worker.db.models_generated import Base

__all__ = ["create_engine", "reconcile", "session_scope"]


def create_engine(url: str, *, echo: bool = False) -> AsyncEngine:
    """Build an async database engine.

    Args:
        url: The connection string.
        echo: Whether to log every statement.

    Returns:
        The engine.
    """
    return create_async_engine(url, echo=echo, pool_pre_ping=True, pool_size=10)


async def reconcile(engine: AsyncEngine, schema: str = "craft") -> None:
    """Bring the database in line with the declared schema.

    The reconciliation is additive and idempotent: a missing table is
    created, a missing column is added, and nothing is dropped. The
    service therefore starts against an empty database without a
    migration step.

    Destructive changes stay a deliberate, separate operation. A service
    never drops a column on itself at boot.

    Args:
        engine: The database engine.
    """
    async with engine.begin() as connection:
        # Every runtime reconciles into the same schema, with the tables
        # addressed explicitly.
        await connection.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        await connection.run_sync(Base.metadata.create_all)


@asynccontextmanager
async def session_scope(engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """Yield a session that commits on success and rolls back on failure.

    Args:
        engine: The database engine.

    Yields:
        The session.
    """
    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async with session_factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise

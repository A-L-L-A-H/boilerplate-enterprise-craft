"""Integration tests for the database layer.

These tests need a real Postgres, because the behaviour under test is the
schema reconciliation itself: a unit test with a mocked driver would not
prove that the table is actually created.
"""

from __future__ import annotations

import os
import time
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from craft_worker.db.client import create_engine, reconcile, session_scope
from craft_worker.db.users_repository import (
    CreateUserInput,
    UserConflictError,
    UsersRepository,
)

DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+asyncpg://craft:craft@localhost:5432/craft",
)


def unique_email(prefix: str) -> str:
    """Build an email unique to this test run.

    A row left behind by an earlier run must not cause a conflict.
    """
    return f"test-{prefix}-{time.time_ns()}@example.com"


@pytest_asyncio.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    """Provide an engine with the schema reconciled."""
    db_engine = create_engine(DATABASE_URL)
    await reconcile(db_engine)
    yield db_engine
    await db_engine.dispose()


@pytest_asyncio.fixture
async def session(engine: AsyncEngine) -> AsyncIterator[object]:
    """Provide a session bound to the engine."""
    async with session_scope(engine) as active:
        yield active


async def test_reconcile_creates_the_table(engine: AsyncEngine) -> None:
    async with engine.connect() as connection:
        result = await connection.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_name = 'users'"),
        )
        rows = result.fetchall()

    assert len(rows) == 1


async def test_reconcile_is_idempotent(engine: AsyncEngine) -> None:
    await reconcile(engine)
    await reconcile(engine)

    async with engine.connect() as connection:
        result = await connection.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_name = 'users'"),
        )
        rows = result.fetchall()

    assert len(rows) == 1


async def test_reconcile_creates_the_declared_columns(engine: AsyncEngine) -> None:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'users'",
            ),
        )
        columns = {row[0] for row in result.fetchall()}

    assert "email" in columns
    assert "display_name" in columns
    assert "status" in columns
    assert "created_at" in columns


async def test_reconcile_creates_the_declared_indexes(engine: AsyncEngine) -> None:
    async with engine.connect() as connection:
        result = await connection.execute(
            text("SELECT indexname FROM pg_indexes WHERE tablename = 'users'"),
        )
        indexes = {row[0] for row in result.fetchall()}

    assert "users_status_idx" in indexes
    assert "users_created_at_idx" in indexes


async def test_repository_round_trip(session) -> None:
    repository = UsersRepository(session)

    email = unique_email("ada")

    created = await repository.create(
        CreateUserInput(email=email, display_name="Ada Lovelace", password_hash="hash"),
    )

    assert created.id
    assert created.email == email
    assert created.status == "active"

    found = await repository.find_by_id(created.id)
    assert found is not None
    assert found.email == email


async def test_repository_keeps_data_across_a_reconnect(engine: AsyncEngine) -> None:
    async with session_scope(engine) as active:
        repository = UsersRepository(active)
        created = await repository.create(
            CreateUserInput(
                email=unique_email("grace"),
                display_name="Grace Hopper",
                password_hash="hash",
            ),
        )

    # A second engine stands in for a restarted process.
    second = create_engine(DATABASE_URL)
    try:
        async with session_scope(second) as active:
            found = await UsersRepository(active).find_by_id(created.id)
            assert found is not None
            assert found.display_name == "Grace Hopper"
    finally:
        await second.dispose()


async def test_repository_rejects_a_duplicate_email(session) -> None:
    repository = UsersRepository(session)

    email = unique_email("duplicate")

    await repository.create(
        CreateUserInput(email=email, display_name="First", password_hash="hash")
    )

    with pytest.raises(UserConflictError):
        await repository.create(
            CreateUserInput(email=email, display_name="Second", password_hash="hash")
        )

    # The failed insert leaves the session needing a rollback, which the
    # caller owns.
    await session.rollback()


async def test_repository_updates_and_deletes(session) -> None:
    repository = UsersRepository(session)

    created = await repository.create(
        CreateUserInput(
            email=unique_email("mutable"),
            display_name="Before",
            password_hash="hash",
        ),
    )

    updated = await repository.update_display_name(created.id, "After")
    assert updated is not None
    assert updated.display_name == "After"

    assert await repository.delete(created.id) is True
    assert await repository.find_by_id(created.id) is None


async def test_repository_lists_and_counts(session) -> None:
    repository = UsersRepository(session)

    await repository.create(
        CreateUserInput(email=unique_email("listed"), display_name="Listed", password_hash="hash")
    )

    users = await repository.list(limit=100)
    assert len(users) > 0

    count = await repository.count()
    assert count == len(users)

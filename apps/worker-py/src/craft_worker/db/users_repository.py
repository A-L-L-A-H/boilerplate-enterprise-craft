"""The user repository.

Every query is built by the ORM, so values are parameterised and SQL
injection is structurally impossible.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from craft_worker.db.models_generated import Users

__all__ = ["CreateUserInput", "UserRecord", "UsersRepository"]


class UserNotFoundError(Exception):
    """Raised when a user does not exist."""


class UserConflictError(Exception):
    """Raised when a uniqueness constraint is violated."""


class UserRecord:
    """The public representation of a user."""

    def __init__(
        self,
        id: str,
        email: str,
        display_name: str,
        status: str,
        roles: dict[str, Any] | None,
        metadata: dict[str, Any] | None,
        created_at: Any,
        updated_at: Any,
    ) -> None:
        """Store the user's fields."""
        self.id = id
        self.email = email
        self.display_name = display_name
        self.status = status
        self.roles = roles or {}
        self.metadata = metadata or {}
        self.created_at = created_at
        self.updated_at = updated_at


class CreateUserInput:
    """The input for creating a user."""

    def __init__(
        self,
        email: str,
        display_name: str,
        password_hash: str,
        status: str = "active",
        roles: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        """Store the fields to create."""
        self.email = email
        self.display_name = display_name
        self.password_hash = password_hash
        self.status = status
        self.roles = roles or {}
        self.metadata = metadata


class UsersRepository:
    """Reads and writes users."""

    def __init__(self, session: AsyncSession) -> None:
        """Store the session the repository reads and writes through."""
        self._session = session

    async def create(self, user: CreateUserInput) -> UserRecord:
        """Create a user.

        Raises:
            UserConflictError: When the email is already in use.
        """
        now = datetime.now(UTC)

        record = Users(
            id=uuid.uuid4(),
            email=user.email,
            display_name=user.display_name,
            password_hash=user.password_hash,
            status=user.status,
            roles=user.roles,
            metadata_=user.metadata,
            created_at=now,
            updated_at=now,
        )

        self._session.add(record)

        try:
            await self._session.flush()
        except IntegrityError as error:
            # The session is left for the caller to roll back, so a failed
            # insert does not break the surrounding transaction.
            detail = str(getattr(error, "orig", error))
            if "email" in detail or "unique" in detail.lower():
                raise UserConflictError("a user with this email already exists") from error
            raise

        return _to_record(record)

    async def find_by_id(self, user_id: str) -> UserRecord | None:
        """Fetch a user by id."""
        result = await self._session.execute(select(Users).where(Users.id == user_id))
        record = result.scalar_one_or_none()
        return _to_record(record) if record else None

    async def find_by_email(self, email: str) -> UserRecord | None:
        """Fetch a user by email."""
        result = await self._session.execute(select(Users).where(Users.email == email))
        record = result.scalar_one_or_none()
        return _to_record(record) if record else None

    async def list(self, limit: int = 50, status: str | None = None) -> list[UserRecord]:
        """List users, optionally filtered by status."""
        query = select(Users).limit(limit)
        if status:
            query = query.where(Users.status == status)

        result = await self._session.execute(query)
        return [_to_record(record) for record in result.scalars().all()]

    async def update_display_name(self, user_id: str, display_name: str) -> UserRecord | None:
        """Change a user's display name."""
        record = await self.find_by_id(user_id)
        if record is None:
            return None

        model = await self._session.get(Users, user_id)
        if model is None:
            return None

        model.display_name = display_name
        await self._session.flush()

        return _to_record(model)

    async def delete(self, user_id: str) -> bool:
        """Remove a user."""
        model = await self._session.get(Users, user_id)
        if model is None:
            return False

        await self._session.delete(model)
        await self._session.flush()
        return True

    async def count(self, status: str | None = None) -> int:
        """Count the users, optionally filtered by status."""
        query = select(func.count()).select_from(Users)
        if status:
            query = query.where(Users.status == status)

        result = await self._session.execute(query)
        return int(result.scalar_one())


def _to_record(model: Users) -> UserRecord:
    """Map a model to the public shape."""
    return UserRecord(
        id=str(model.id),
        email=model.email,
        display_name=model.display_name,
        status=model.status,
        roles=model.roles,
        metadata=model.metadata_,
        created_at=model.created_at,
        updated_at=model.updated_at,
    )

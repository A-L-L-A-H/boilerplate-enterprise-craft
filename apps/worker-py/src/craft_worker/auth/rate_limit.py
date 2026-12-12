"""A rate limiter that keeps its state in the process.

The limiter is a token bucket per key. It is deliberately simple and
dependency-free, so every runtime implements the same behaviour. A
deployment that runs more than one instance puts a shared limiter in
front of them at the edge.

The rules mirror ``packages/auth-core/src/rate-limit.ts``.
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

__all__ = ["RateLimitResult", "RateLimiter"]


@dataclass(frozen=True, slots=True)
class RateLimitResult:
    """The result of a rate limit check."""

    allowed: bool
    remaining: int
    reset_at: int
    limit: int


@dataclass(slots=True)
class _Bucket:
    """The state of one bucket."""

    tokens: float
    updated_at: int


class RateLimiter:
    """A per-key token bucket rate limiter."""

    def __init__(
        self,
        limit_per_minute: int,
        now: Callable[[], int] | None = None,
    ) -> None:
        """Create the limiter.

        Args:
            limit_per_minute: How many requests a key may make per
                minute.
            now: The clock, in milliseconds since the epoch. Injectable
                so the tests do not depend on the wall clock.
        """
        self._limit_per_minute = limit_per_minute
        self._now = now if now is not None else _epoch_millis
        self._buckets: dict[str, _Bucket] = {}
        self._lock = threading.Lock()

    def consume(self, key: str) -> RateLimitResult:
        """Consume a token for a key.

        Args:
            key: The key, usually the principal's subject.

        Returns:
            Whether the request is allowed, and the remaining budget.
        """
        with self._lock:
            now = self._now()
            bucket = self._buckets.get(key)

            # The bucket refills continuously, so the allowance per
            # millisecond is the per-minute limit spread over a minute.
            refill_per_ms = self._limit_per_minute / 60_000

            if bucket is None:
                self._buckets[key] = _Bucket(tokens=self._limit_per_minute - 1, updated_at=now)
                return RateLimitResult(
                    allowed=True,
                    remaining=self._limit_per_minute - 1,
                    reset_at=now + 60_000,
                    limit=self._limit_per_minute,
                )

            elapsed = max(0, now - bucket.updated_at)
            refilled = min(self._limit_per_minute, bucket.tokens + elapsed * refill_per_ms)

            if refilled < 1:
                bucket.tokens = refilled
                bucket.updated_at = now

                wait_ms = math.ceil((1 - refilled) / refill_per_ms)
                return RateLimitResult(
                    allowed=False,
                    remaining=0,
                    reset_at=now + wait_ms,
                    limit=self._limit_per_minute,
                )

            bucket.tokens = refilled - 1
            bucket.updated_at = now

            return RateLimitResult(
                allowed=True,
                remaining=math.floor(bucket.tokens),
                reset_at=now + 60_000,
                limit=self._limit_per_minute,
            )

    def forget(self, key: str) -> None:
        """Forget a key, so a revoked principal stops consuming budget.

        Args:
            key: The key to forget.
        """
        with self._lock:
            self._buckets.pop(key, None)

    def reset(self) -> None:
        """Forget every key."""
        with self._lock:
            self._buckets.clear()

    def prune(self, max_age_ms: int, now: int | None = None) -> int:
        """Remove the buckets that have not been used for a while.

        Args:
            max_age_ms: How long a bucket may stay idle.
            now: The clock, in milliseconds since the epoch.

        Returns:
            How many buckets were removed.
        """
        with self._lock:
            moment = self._now() if now is None else now
            stale = [
                key
                for key, bucket in self._buckets.items()
                if moment - bucket.updated_at > max_age_ms
            ]
            for key in stale:
                del self._buckets[key]
            return len(stale)


def _epoch_millis() -> int:
    """The current time in milliseconds since the epoch.

    Returns:
        The current time.
    """
    return time.time_ns() // 1_000_000

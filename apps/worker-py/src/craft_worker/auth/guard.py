"""The guard that authenticates a request and checks its scopes.

The token is verified before the handler runs, so an unauthorised
request never reaches the business logic. The scope requirement comes
from the shared route catalogue, so the contract is the same in every
runtime.

The rules mirror ``apps/api-ts/src/auth/auth.guard.ts``.
"""

from __future__ import annotations

import math
import time
from collections.abc import Mapping

from craft_worker.auth.rate_limit import RateLimiter
from craft_worker.auth.rbac import has_all_scopes, scopes_for_route
from craft_worker.auth.types import (
    AuthConfig,
    AuthFailure,
    AuthResult,
    AuthSuccess,
    RateLimitFailure,
)
from craft_worker.auth.verifier import TokenVerifier

__all__ = ["AuthGuard", "bearer_token"]

_BEARER_PREFIX = "bearer "


def bearer_token(header: str | None) -> str | None:
    """Read the bearer token out of an ``Authorization`` header.

    The scheme is matched without regard to case, and the token itself
    is trimmed.

    Args:
        header: The value of the header.

    Returns:
        The raw token, or ``None`` when the header does not carry one.
    """
    if not header or not header.lower().startswith(_BEARER_PREFIX):
        return None

    token = header[len(_BEARER_PREFIX) :].strip()
    return token if token else None


class AuthGuard:
    """Authenticates requests and checks their scopes."""

    def __init__(
        self,
        verifier: TokenVerifier,
        config: AuthConfig,
        limiter: RateLimiter | None = None,
    ) -> None:
        """Create the guard.

        Args:
            verifier: The verifier that checks the token.
            config: The authentication configuration.
            limiter: The rate limiter. One is created from the
                configuration when it is not given.
        """
        self._verifier = verifier
        self._config = config
        self._limiter = (
            limiter if limiter is not None else RateLimiter(config.rate_limit_per_minute)
        )

    def authenticate(
        self,
        headers: Mapping[str, str] | None,
        method: str = "GET",
        path: str = "/",
    ) -> AuthResult:
        """Authenticate a request and check its scopes.

        Args:
            headers: The headers of the request.
            method: The HTTP method of the request.
            path: The path of the request.

        Returns:
            The principal the request runs as, or the reason it was
            refused.
        """
        header = _header(headers, "authorization")
        token = bearer_token(header)
        if token is None:
            return AuthFailure(
                reason="missing_token",
                message="An access token is required.",
            )

        result = self._verifier.verify(token)
        if not result.ok:
            return result

        principal = result.principal

        # The rate limit is applied per principal, so one client cannot
        # exhaust the service's capacity for the others.
        limit = self._limiter.consume(principal.subject)
        if not limit.allowed:
            return RateLimitFailure(
                reason="rate_limited",
                message="The request rate limit has been exceeded.",
                retry_after_seconds=max(0, math.ceil((limit.reset_at - _now_millis()) / 1000)),
            )

        required = scopes_for_route(method, path)
        if not has_all_scopes(principal, required):
            return AuthFailure(
                reason="insufficient_scope",
                message=f"The request requires the scope {', '.join(required)}.",
            )

        return AuthSuccess(principal=principal)


def _header(headers: Mapping[str, str] | None, name: str) -> str | None:
    """Read a header without regard to its case.

    Args:
        headers: The headers of the request.
        name: The name of the header.

    Returns:
        The value of the header, or ``None`` when it is absent.
    """
    if not headers:
        return None

    lowered = name.lower()
    for key, value in headers.items():
        if key.lower() == lowered:
            return value
    return None


def _now_millis() -> int:
    """The current time in milliseconds since the epoch.

    Returns:
        The current time.
    """
    return time.time_ns() // 1_000_000

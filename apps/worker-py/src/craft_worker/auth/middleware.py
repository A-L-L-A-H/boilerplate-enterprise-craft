"""The authentication middleware for the FastAPI application.

Every route except the probes requires a valid access token, and the
scopes the route needs are checked before the handler runs.
"""

from __future__ import annotations

import os
from collections.abc import Awaitable, Callable

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from craft_worker.auth import (
    AuthConfig,
    AuthFailure,
    AuthGuard,
    AuthSuccess,
    RateLimitFailure,
    TokenVerifier,
    load_auth_config,
)

__all__ = ["AuthMiddleware", "auth_configured", "build_guard"]

# The paths that stay open.
#
# The probes and the metrics endpoint are scraped or polled without a
# principal, so they cannot require one.
OPEN_PATHS = frozenset({"/healthz", "/readyz", "/metrics"})


def auth_configured() -> bool:
    """Report whether the service is configured to authenticate requests.

    A deployment without the identity provider settings runs open, which
    is only appropriate for a local development stack.
    """
    return bool(os.environ.get("AUTH_JWKS_URI")) and bool(os.environ.get("AUTH_ISSUER"))


def build_guard(config: AuthConfig | None = None) -> AuthGuard:
    """Build the guard from the environment.

    Args:
        config: The configuration. It is read from the environment when
            it is not given.

    Returns:
        The guard.
    """
    resolved = config or load_auth_config()
    return AuthGuard(TokenVerifier(resolved), resolved)


class AuthMiddleware(BaseHTTPMiddleware):
    """Authenticates the request and checks its scopes."""

    def __init__(self, app: Callable[..., Awaitable[None]], guard: AuthGuard) -> None:
        """Create the middleware.

        Args:
            app: The application the middleware wraps.
            guard: The guard that authenticates the request.
        """
        super().__init__(app)
        self._guard = guard

    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[object]],
    ) -> object:
        """Authenticate the request before it reaches the handler.

        Args:
            request: The incoming request.
            call_next: The next handler.

        Returns:
            The response.
        """
        path = request.url.path.rstrip("/") or "/"

        if path in OPEN_PATHS:
            return await call_next(request)

        result = self._guard.authenticate(request.headers, request.method, path)

        if isinstance(result, AuthSuccess):
            return await call_next(request)

        if isinstance(result, RateLimitFailure):
            return JSONResponse(
                status_code=429,
                headers={"retry-after": str(result.retry_after_seconds)},
                content={
                    "statusCode": 429,
                    "code": result.reason,
                    "message": result.message,
                    "retryAfterSeconds": result.retry_after_seconds,
                },
            )

        if isinstance(result, AuthFailure):
            status = 403 if result.reason == "insufficient_scope" else 401

            return JSONResponse(
                status_code=status,
                content={
                    "statusCode": status,
                    "code": result.reason,
                    "message": result.message,
                },
            )

        return await call_next(request)

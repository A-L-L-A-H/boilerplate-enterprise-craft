"""The authentication contract.

These types mirror ``packages/auth-core/src/types.ts``. The contract is
shared by every runtime: the claims a token carries, the principal a
request runs as, and the configuration that decides how a token is
verified. The other runtimes implement the same rules, so a token
accepted in one service is accepted in all of them.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal

__all__ = [
    "DEFAULT_AUTH_CONFIG",
    "AuthConfig",
    "AuthFailure",
    "AuthFailureReason",
    "AuthResult",
    "AuthSuccess",
    "Principal",
    "RateLimitFailure",
    "load_auth_config",
]


@dataclass(frozen=True, slots=True)
class Principal:
    """The principal a request runs as."""

    subject: str
    email: str | None = None
    roles: list[str] = field(default_factory=list)
    scopes: list[str] = field(default_factory=list)
    tenant: str | None = None


@dataclass(frozen=True, slots=True)
class AuthConfig:
    """The configuration that decides how a token is verified."""

    issuer: str
    audience: str
    jwks_uri: str
    access_token_ttl_seconds: int
    refresh_token_ttl_seconds: int
    rate_limit_per_minute: int
    clock_skew_seconds: int


DEFAULT_AUTH_CONFIG = AuthConfig(
    issuer="https://auth.craft.local",
    audience="craft-api",
    jwks_uri="http://localhost:8085/.well-known/jwks.json",
    access_token_ttl_seconds=900,
    refresh_token_ttl_seconds=60 * 60 * 24 * 30,
    rate_limit_per_minute=120,
    clock_skew_seconds=30,
)

# Why a token was refused. The reasons are stable, so the same failure
# is reported the same way in every runtime.
AuthFailureReason = Literal[
    "missing_token",
    "invalid_token",
    "expired_token",
    "not_yet_valid",
    "wrong_issuer",
    "wrong_audience",
    "insufficient_scope",
    "inactive_user",
]


@dataclass(frozen=True, slots=True)
class AuthSuccess:
    """The outcome of a successful authentication."""

    principal: Principal
    ok: Literal[True] = True


@dataclass(frozen=True, slots=True)
class AuthFailure:
    """The outcome of a refused authentication."""

    reason: AuthFailureReason
    message: str
    ok: Literal[False] = False


@dataclass(frozen=True, slots=True)
class RateLimitFailure:
    """The outcome of a request that ran out of budget.

    The rate limit is reported separately from the scope failures,
    because the client can act on it by waiting rather than by asking
    for a wider scope.
    """

    reason: Literal["rate_limited"]
    message: str
    retry_after_seconds: int
    ok: Literal[False] = False


AuthResult = AuthSuccess | AuthFailure | RateLimitFailure


def _parse_int(raw: str) -> int | None:
    """Parse an integer the way ``Number.parseInt`` does.

    A leading integer is read and the rest ignored, so ``"12abc"`` is
    twelve. A value that does not start with a number is rejected.

    Args:
        raw: The text to parse.

    Returns:
        The parsed integer, or ``None`` when the text does not start
        with one.
    """
    text = raw.strip()
    sign = 1
    if text[:1] in {"+", "-"}:
        sign = -1 if text[0] == "-" else 1
        text = text[1:]

    digits = ""
    for character in text:
        if not character.isdigit():
            break
        digits += character

    if not digits:
        return None
    return sign * int(digits)


def load_auth_config(source: Mapping[str, str] | None = None) -> AuthConfig:
    """Read the authentication configuration from the environment.

    The configuration is validated once, so a misconfigured deployment
    fails at boot rather than at the first request.

    Args:
        source: The environment to read from. The process environment is
            used when it is not given.

    Returns:
        The configuration.

    Raises:
        ValueError: When the environment contains an invalid value.
    """
    environment: Mapping[str, str] = os.environ if source is None else source

    def number(key: str, fallback: int) -> int:
        raw = environment.get(key)
        if raw is None or raw == "":
            return fallback
        parsed = _parse_int(raw)
        if parsed is None:
            raise ValueError(f"{key} must be an integer, got {raw!r}")
        return parsed

    return AuthConfig(
        issuer=environment.get("AUTH_ISSUER") or DEFAULT_AUTH_CONFIG.issuer,
        audience=environment.get("AUTH_AUDIENCE") or DEFAULT_AUTH_CONFIG.audience,
        jwks_uri=environment.get("AUTH_JWKS_URI") or DEFAULT_AUTH_CONFIG.jwks_uri,
        access_token_ttl_seconds=number(
            "AUTH_ACCESS_TOKEN_TTL_SECONDS",
            DEFAULT_AUTH_CONFIG.access_token_ttl_seconds,
        ),
        refresh_token_ttl_seconds=number(
            "AUTH_REFRESH_TOKEN_TTL_SECONDS",
            DEFAULT_AUTH_CONFIG.refresh_token_ttl_seconds,
        ),
        rate_limit_per_minute=number(
            "AUTH_RATE_LIMIT_PER_MINUTE",
            DEFAULT_AUTH_CONFIG.rate_limit_per_minute,
        ),
        clock_skew_seconds=number(
            "AUTH_CLOCK_SKEW_SECONDS",
            DEFAULT_AUTH_CONFIG.clock_skew_seconds,
        ),
    )

"""Verification of the access tokens the platform accepts.

The keys come from a JWKS endpoint, so a key rotation does not require a
restart: an unknown key id makes the client fetch the set again.

The verification mirrors ``apps/api-ts/src/auth/token.service.ts``: the
same claims are checked, in the same order, and a failure is reported
with the same reason, so the runtimes cannot disagree about whether a
token is acceptable.
"""

from __future__ import annotations

import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

import jwt
from jwt import PyJWKClient
from jwt.exceptions import (
    ExpiredSignatureError,
    ImmatureSignatureError,
    InvalidAudienceError,
    InvalidIssuerError,
    PyJWKClientError,
    PyJWTError,
)

from craft_worker.auth.rbac import principal_from_claims
from craft_worker.auth.types import AuthConfig, AuthFailure, AuthResult, AuthSuccess

__all__ = ["TokenVerifier", "classify"]

# Only RS256 is accepted. The list is fixed rather than read from the
# token, so an attacker cannot choose the algorithm that verifies it.
_ALGORITHMS = ["RS256"]

# The timeouts and lifetimes mirror the remote JWK set of the TypeScript
# runtime, so both runtimes refresh their keys on the same schedule.
_JWKS_TIMEOUT_SECONDS = 5
_JWKS_LIFESPAN_SECONDS = 10 * 60
_JWKS_COOLDOWN_SECONDS = 30


def _now() -> float:
    """The current time in seconds since the epoch.

    Returns:
        The current time.
    """
    return time.time()


def _numeric_date(value: Any) -> float | None:
    """Read a claim that holds a timestamp.

    Args:
        value: The raw claim.

    Returns:
        The timestamp, or ``None`` when the claim does not hold one.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None


class TokenVerifier:
    """Verifies the access tokens the platform accepts."""

    def __init__(
        self,
        config: AuthConfig,
        jwks_client: PyJWKClient | None = None,
    ) -> None:
        """Create the verifier.

        Args:
            config: The authentication configuration.
            jwks_client: The client that fetches the signing keys. A
                client for the configured endpoint is used when it is
                not given.
        """
        self._config = config
        self._jwks = jwks_client or PyJWKClient(
            config.jwks_uri,
            cache_jwk_set=True,
            lifespan=_JWKS_LIFESPAN_SECONDS,
            cooldown_duration=_JWKS_COOLDOWN_SECONDS,
            timeout=_JWKS_TIMEOUT_SECONDS,
        )

    def verify(self, token: str) -> AuthResult:
        """Verify a bearer token and build the principal it describes.

        Args:
            token: The raw token.

        Returns:
            The result of the verification.
        """
        try:
            signing_key = self._jwks.get_signing_key_from_jwt(token)
        except PyJWKClientError, PyJWTError, ValueError, KeyError:
            return AuthFailure(
                reason="invalid_token",
                message="The access token could not be verified.",
            )

        try:
            # The signature is checked first, so the claims of an
            # unverified token are never read. The claims are checked
            # separately below, in the order the other runtimes use.
            payload = jwt.decode(
                token,
                signing_key,
                algorithms=_ALGORITHMS,
                options={
                    "verify_signature": True,
                    "verify_exp": False,
                    "verify_nbf": False,
                    "verify_iat": False,
                    "verify_aud": False,
                    "verify_iss": False,
                    "verify_sub": False,
                    "verify_jti": False,
                },
            )
        except PyJWTError:
            return AuthFailure(
                reason="invalid_token",
                message="The access token could not be verified.",
            )

        return self._check_claims(payload)

    def _check_claims(self, payload: Mapping[str, Any]) -> AuthResult:
        """Check the claims of a token whose signature is verified.

        The order of the checks is the one the other runtimes use: the
        issuer, the audience, the not-before and the expiry. A token
        that breaks several of them reports the first, so the same
        token always produces the same reason.

        Args:
            payload: The claims of the token.

        Returns:
            The result of the verification.
        """
        # Both claims have to be present before either is compared. A
        # token that is missing one is reported as invalid rather than
        # as a mismatching issuer or audience.
        if "iss" not in payload or "aud" not in payload:
            return AuthFailure(
                reason="invalid_token",
                message="The access token claims are not valid.",
            )

        if not self._issuer_matches(payload["iss"]):
            return AuthFailure(
                reason="wrong_issuer",
                message="The access token was issued by another party.",
            )

        if not self._audience_matches(payload["aud"]):
            return AuthFailure(
                reason="wrong_audience",
                message="The access token is for another audience.",
            )

        leeway = self._config.clock_skew_seconds
        now = datetime.now(UTC).timestamp()

        not_before = payload.get("nbf")
        if not_before is not None:
            timestamp = _numeric_date(not_before)
            if timestamp is None or timestamp > now + leeway:
                return AuthFailure(
                    reason="not_yet_valid",
                    message="The access token is not valid yet.",
                )

        expiry = payload.get("exp")
        if expiry is not None:
            timestamp = _numeric_date(expiry)
            if timestamp is None or timestamp <= now - leeway:
                return AuthFailure(
                    reason="expired_token",
                    message="The access token has expired.",
                )

        return AuthSuccess(principal=principal_from_claims(payload))

    def _issuer_matches(self, issuer: Any) -> bool:
        """Check whether the issuer claim matches the expected one.

        Args:
            issuer: The issuer claim of the token.

        Returns:
            Whether the issuer matches.
        """
        return isinstance(issuer, str) and issuer == self._config.issuer

    def _audience_matches(self, audience: Any) -> bool:
        """Check whether the audience claim matches the expected one.

        The audience claim may hold one value or a list of them, and the
        token is accepted when the expected audience is among them.

        Args:
            audience: The audience claim of the token.

        Returns:
            Whether the audience matches.
        """
        expected = self._config.audience
        if isinstance(audience, str):
            return audience == expected
        if isinstance(audience, list):
            return any(isinstance(entry, str) and entry == expected for entry in audience)
        return False


def classify(error: Exception) -> tuple[str, str]:
    """Turn a verification error into a reason the caller can act on.

    The reasons are stable, so the same failure is reported the same way
    in every runtime.

    Args:
        error: The error the verification raised.

    Returns:
        The reason and the message.
    """
    if isinstance(error, ExpiredSignatureError):
        return "expired_token", "The access token has expired."

    if isinstance(error, ImmatureSignatureError):
        return "not_yet_valid", "The access token is not valid yet."

    if isinstance(error, InvalidIssuerError):
        return "wrong_issuer", "The access token was issued by another party."

    if isinstance(error, InvalidAudienceError):
        return "wrong_audience", "The access token is for another audience."

    return "invalid_token", "The access token could not be verified."

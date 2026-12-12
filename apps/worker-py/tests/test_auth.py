"""Tests for the authentication module.

The tests sign their own tokens with a key pair generated on the fly,
so they exercise the real verification path without a network call.
"""

from __future__ import annotations

import json
import time
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from craft_worker.auth import (
    DEFAULT_AUTH_CONFIG,
    AuthConfig,
    AuthGuard,
    RateLimiter,
    TokenVerifier,
    has_all_scopes,
    has_role,
    has_scope,
    load_auth_config,
    normalise_path,
    principal_from_claims,
    scopes_for_roles,
    scopes_for_route,
)
from craft_worker.auth.rbac import ROLES, load_role_catalogue

ISSUER = "https://auth.craft.test"
AUDIENCE = "craft-api-test"
KID = "craft-test-key"


class FakeJWKClient:
    """A JWKS client that serves one key and counts the fetches.

    The real client talks to an HTTP endpoint. This one answers in
    memory, so the tests can watch how the keys are cached and
    refreshed.
    """

    def __init__(self, keys: list[Any]) -> None:
        """Store the keys the client serves.

        Args:
            keys: The keys, each carrying a ``key_id``.
        """
        self.keys = keys
        self.fetches = 0

    def get_signing_key_from_jwt(self, token: str) -> Any:
        """Return the key whose id matches the header of the token.

        Args:
            token: The encoded token.

        Returns:
            The matching key.

        Raises:
            jwt.exceptions.PyJWKClientError: When no key matches.
        """
        from jwt.exceptions import PyJWKClientError

        header = jwt.get_unverified_header(token)
        kid = header.get("kid")
        for key in self.keys:
            if key.key_id == kid:
                return key

        self.fetches += 1
        raise PyJWKClientError(f'Unable to find a signing key that matches: "{kid}"')


@pytest.fixture(scope="module")
def key_pair() -> tuple[Any, Any]:
    """Generate an RSA key pair for the tests to sign with."""
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return private_key, private_key.public_key()


@pytest.fixture(scope="module")
def jwk(key_pair: tuple[Any, Any]) -> Any:
    """Build the JWK of the public key, as the JWKS endpoint serves it."""
    from jwt.algorithms import RSAAlgorithm

    _, public_key = key_pair
    data = json.loads(RSAAlgorithm.to_jwk(public_key))
    data["kid"] = KID
    data["alg"] = "RS256"
    data["use"] = "sig"
    return jwt.PyJWK(data)


@pytest.fixture
def config() -> AuthConfig:
    """Provide an authentication configuration for the tests."""
    return AuthConfig(
        issuer=ISSUER,
        audience=AUDIENCE,
        jwks_uri="https://auth.craft.test/.well-known/jwks.json",
        access_token_ttl_seconds=900,
        refresh_token_ttl_seconds=60 * 60 * 24 * 30,
        rate_limit_per_minute=120,
        clock_skew_seconds=30,
    )


@pytest.fixture
def verifier(config: AuthConfig, jwk: Any) -> TokenVerifier:
    """Provide a verifier that reads its keys from memory."""
    return TokenVerifier(config, jwks_client=FakeJWKClient([jwk]))


def sign(
    key_pair: tuple[Any, Any],
    jwk: Any,
    **claims: Any,
) -> str:
    """Sign a token with the test key.

    Args:
        key_pair: The key pair to sign with.
        jwk: The JWK, which carries the key id.
        claims: The claims to put in the token.

    Returns:
        The encoded token.
    """
    private_key, _ = key_pair
    now = int(time.time())
    payload: dict[str, Any] = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": "user-1",
        "iat": now,
        "exp": now + 900,
    }
    payload.update(claims)

    return jwt.encode(
        payload,
        private_key,
        algorithm="RS256",
        headers={"kid": jwk.key_id},
    )


def bearer(token: str) -> dict[str, str]:
    """Build the headers of a request that carries a token.

    Args:
        token: The raw token.

    Returns:
        The headers.
    """
    return {"Authorization": f"Bearer {token}"}


# --- The verifier ----------------------------------------------------------


def test_valid_token_yields_a_principal(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    token = sign(key_pair, jwk, email="ada@example.com", roles=["viewer"], tenant="acme")

    result = verifier.verify(token)

    assert result.ok
    assert result.principal.subject == "user-1"
    assert result.principal.email == "ada@example.com"
    assert result.principal.tenant == "acme"
    assert result.principal.roles == ["viewer"]
    assert "users:read" in result.principal.scopes


def test_token_scopes_are_united_with_role_scopes(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    token = sign(key_pair, jwk, roles=["viewer"], scopes=["custom:scope"])

    result = verifier.verify(token)

    assert result.ok
    assert "custom:scope" in result.principal.scopes
    assert "users:read" in result.principal.scopes


def test_expired_token_is_refused(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    now = int(time.time())
    token = sign(key_pair, jwk, exp=now - 3600)

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "expired_token"


def test_token_within_the_clock_skew_is_accepted(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    now = int(time.time())
    token = sign(key_pair, jwk, exp=now - 10)

    result = verifier.verify(token)

    assert result.ok


def test_token_issued_by_another_party_is_refused(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    token = sign(key_pair, jwk, iss="https://evil.example.com")

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "wrong_issuer"


def test_token_for_another_audience_is_refused(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    token = sign(key_pair, jwk, aud="another-api")

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "wrong_audience"


def test_token_with_an_audience_list_accepts_the_expected_one(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    token = sign(key_pair, jwk, aud=["another-api", AUDIENCE])

    result = verifier.verify(token)

    assert result.ok


def test_token_that_is_not_yet_valid_is_refused(
    verifier: TokenVerifier, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    now = int(time.time())
    token = sign(key_pair, jwk, nbf=now + 3600)

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "not_yet_valid"


def test_token_signed_with_another_key_is_refused(verifier: TokenVerifier, jwk: Any) -> None:
    other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    token = jwt.encode(
        {"iss": ISSUER, "aud": AUDIENCE, "sub": "user-1"},
        other_key,
        algorithm="RS256",
        headers={"kid": KID},
    )

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "invalid_token"


def test_token_that_is_not_a_jwt_is_refused(verifier: TokenVerifier) -> None:
    result = verifier.verify("not-a-token")

    assert not result.ok
    assert result.reason == "invalid_token"


def test_token_with_an_unknown_key_id_is_refused(
    verifier: TokenVerifier, key_pair: tuple[Any, Any]
) -> None:
    private_key, _ = key_pair
    token = jwt.encode(
        {"iss": ISSUER, "aud": AUDIENCE, "sub": "user-1"},
        private_key,
        algorithm="RS256",
        headers={"kid": "another-key"},
    )

    result = verifier.verify(token)

    assert not result.ok
    assert result.reason == "invalid_token"


# --- The guard -------------------------------------------------------------


def test_request_without_a_header_is_refused(verifier: TokenVerifier, config: AuthConfig) -> None:
    guard = AuthGuard(verifier, config)

    result = guard.authenticate({}, method="GET", path="/v1/users")

    assert not result.ok
    assert result.reason == "missing_token"


def test_request_with_a_malformed_header_is_refused(
    verifier: TokenVerifier, config: AuthConfig
) -> None:
    guard = AuthGuard(verifier, config)

    result = guard.authenticate({"Authorization": "Basic abc"}, method="GET", path="/v1/users")

    assert not result.ok
    assert result.reason == "missing_token"


def test_request_with_a_valid_token_is_accepted(
    verifier: TokenVerifier, config: AuthConfig, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    guard = AuthGuard(verifier, config)
    token = sign(key_pair, jwk, roles=["viewer"])

    result = guard.authenticate(bearer(token), method="GET", path="/v1/users")

    assert result.ok
    assert result.principal.subject == "user-1"


def test_request_without_the_required_scope_is_refused(
    verifier: TokenVerifier, config: AuthConfig, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    guard = AuthGuard(verifier, config)
    token = sign(key_pair, jwk, roles=["viewer"])

    result = guard.authenticate(bearer(token), method="DELETE", path="/v1/users/abc")

    assert not result.ok
    assert result.reason == "insufficient_scope"


def test_request_with_the_required_scope_is_accepted(
    verifier: TokenVerifier, config: AuthConfig, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    guard = AuthGuard(verifier, config)
    token = sign(key_pair, jwk, roles=["admin"])

    result = guard.authenticate(bearer(token), method="DELETE", path="/v1/users/abc")

    assert result.ok


def test_the_rate_limit_refuses_a_principal_that_exhausted_its_budget(
    verifier: TokenVerifier, config: AuthConfig, key_pair: tuple[Any, Any], jwk: Any
) -> None:
    limited = AuthConfig(
        issuer=config.issuer,
        audience=config.audience,
        jwks_uri=config.jwks_uri,
        access_token_ttl_seconds=config.access_token_ttl_seconds,
        refresh_token_ttl_seconds=config.refresh_token_ttl_seconds,
        rate_limit_per_minute=2,
        clock_skew_seconds=config.clock_skew_seconds,
    )
    guard = AuthGuard(verifier, limited)
    token = sign(key_pair, jwk, roles=["viewer"])

    assert guard.authenticate(bearer(token), method="GET", path="/v1/users").ok
    assert guard.authenticate(bearer(token), method="GET", path="/v1/users").ok

    result = guard.authenticate(bearer(token), method="GET", path="/v1/users")

    assert not result.ok
    assert result.reason == "rate_limited"


# --- The rate limiter ------------------------------------------------------


def test_the_limiter_allows_requests_up_to_the_limit() -> None:
    limiter = RateLimiter(3, now=lambda: 0)

    assert limiter.consume("a").allowed
    assert limiter.consume("a").allowed
    assert limiter.consume("a").allowed
    assert not limiter.consume("a").allowed


def test_the_limiter_keeps_a_separate_budget_per_key() -> None:
    limiter = RateLimiter(1, now=lambda: 0)

    assert limiter.consume("a").allowed
    assert limiter.consume("b").allowed
    assert not limiter.consume("a").allowed


def test_the_limiter_refills_as_time_passes() -> None:
    now = 0
    limiter = RateLimiter(60, now=lambda: now)

    assert limiter.consume("a").allowed
    assert limiter.consume("a").allowed

    now += 60_000
    assert limiter.consume("a").allowed


def test_the_limiter_reports_the_remaining_budget() -> None:
    limiter = RateLimiter(3, now=lambda: 0)

    assert limiter.consume("a").remaining == 2
    assert limiter.consume("a").remaining == 1


def test_the_limiter_forgets_a_key() -> None:
    limiter = RateLimiter(1, now=lambda: 0)

    assert limiter.consume("a").allowed
    assert not limiter.consume("a").allowed

    limiter.forget("a")
    assert limiter.consume("a").allowed


def test_the_limiter_prunes_the_buckets_that_went_idle() -> None:
    now = 0
    limiter = RateLimiter(60, now=lambda: now)

    limiter.consume("a")
    now += 120_000

    assert limiter.prune(60_000) == 1


# --- The role catalogue ----------------------------------------------------


def test_the_superuser_role_holds_every_scope() -> None:
    scopes = scopes_for_roles(["superuser"])

    assert len(scopes) == len(ROLES.scopes)
    assert "users:write" in scopes
    assert "platform:admin" in scopes


def test_a_normal_role_holds_its_own_scopes() -> None:
    scopes = scopes_for_roles(["viewer"])

    assert "users:read" in scopes
    assert "users:write" not in scopes


def test_an_unknown_role_is_ignored() -> None:
    assert scopes_for_roles(["does-not-exist"]) == []


def test_several_roles_are_united() -> None:
    scopes = scopes_for_roles(["viewer", "operator"])

    assert "users:read" in scopes
    assert "jobs:write" in scopes


def test_the_scopes_are_sorted_and_de_duplicated() -> None:
    scopes = scopes_for_roles(["viewer", "viewer"])

    assert len(set(scopes)) == len(scopes)
    assert scopes == sorted(scopes)


def test_the_principal_holds_the_roles_and_the_scopes() -> None:
    principal = principal_from_claims(
        {"sub": "user-1", "email": "ada@example.com", "roles": ["viewer"]}
    )

    assert principal.subject == "user-1"
    assert principal.email == "ada@example.com"
    assert principal.roles == ["viewer"]
    assert "users:read" in principal.scopes


def test_a_principal_without_roles_holds_no_scopes() -> None:
    principal = principal_from_claims({"sub": "user-1"})

    assert principal.roles == []
    assert principal.scopes == []


def test_has_scope_accepts_an_empty_requirement() -> None:
    principal = principal_from_claims({"sub": "u", "roles": ["viewer"]})

    assert has_scope(principal, "")
    assert has_scope(principal, "users:read")
    assert not has_scope(principal, "users:delete")


def test_has_all_scopes_checks_every_scope() -> None:
    principal = principal_from_claims({"sub": "u", "roles": ["viewer"]})

    assert has_all_scopes(principal, ["users:read"])
    assert not has_all_scopes(principal, ["users:read", "users:delete"])


def test_has_role_checks_the_roles_the_principal_holds() -> None:
    principal = principal_from_claims({"sub": "u", "roles": ["admin"]})

    assert has_role(principal, "admin")
    assert not has_role(principal, "superuser")


# --- The route catalogue ---------------------------------------------------


def test_an_exact_route_is_found() -> None:
    assert scopes_for_route("GET", "/v1/users") == ["users:read"]
    assert scopes_for_route("POST", "/v1/users") == ["users:write"]


def test_a_route_with_a_parameter_is_found() -> None:
    assert scopes_for_route("GET", "/v1/users/abc") == ["users:read"]
    assert scopes_for_route("DELETE", "/v1/users/abc") == ["users:delete"]


def test_a_route_with_a_trailing_slash_is_found() -> None:
    assert scopes_for_route("GET", "/v1/users/") == ["users:read"]


def test_an_unknown_route_requires_nothing() -> None:
    assert scopes_for_route("GET", "/v1/unknown") == []


def test_the_login_route_is_open() -> None:
    assert scopes_for_route("POST", "/v1/auth/login") == []


def test_the_path_is_normalised() -> None:
    assert normalise_path("/v1/users?page=2") == "/v1/users"
    assert normalise_path("/v1/users/") == "/v1/users"
    assert normalise_path("/") == "/"


# --- The configuration -----------------------------------------------------


def test_the_configuration_applies_the_defaults() -> None:
    config = load_auth_config({})

    assert config.issuer == DEFAULT_AUTH_CONFIG.issuer
    assert config.access_token_ttl_seconds == DEFAULT_AUTH_CONFIG.access_token_ttl_seconds
    assert config.rate_limit_per_minute == DEFAULT_AUTH_CONFIG.rate_limit_per_minute


def test_the_configuration_reads_the_environment() -> None:
    config = load_auth_config(
        {
            "AUTH_ISSUER": "https://idp.example.com",
            "AUTH_AUDIENCE": "other-api",
            "AUTH_RATE_LIMIT_PER_MINUTE": "600",
        }
    )

    assert config.issuer == "https://idp.example.com"
    assert config.audience == "other-api"
    assert config.rate_limit_per_minute == 600


def test_the_configuration_rejects_a_value_that_is_not_a_number() -> None:
    with pytest.raises(ValueError, match="must be an integer"):
        load_auth_config({"AUTH_RATE_LIMIT_PER_MINUTE": "many"})


# --- The shared catalogue --------------------------------------------------


def test_the_packaged_catalogue_matches_the_shared_one() -> None:
    shared = load_role_catalogue("/opt/repository/craft/packages/auth-core/roles.json")

    assert shared.scopes == ROLES.scopes
    assert shared.route_scopes == ROLES.route_scopes
    assert set(shared.roles) == set(ROLES.roles)

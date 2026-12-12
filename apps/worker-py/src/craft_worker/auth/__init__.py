"""Authentication and authorisation for the Craft Python worker.

The rules are the shared contract of ``packages/auth-core``. Every
runtime implements the same rules, so a token accepted in one service is
accepted in all of them.
"""

from __future__ import annotations

from craft_worker.auth.guard import AuthGuard, bearer_token
from craft_worker.auth.rate_limit import RateLimiter, RateLimitResult
from craft_worker.auth.rbac import (
    ROLES,
    RoleCatalogue,
    RoleDefinition,
    has_all_scopes,
    has_role,
    has_scope,
    load_role_catalogue,
    normalise_path,
    principal_from_claims,
    scopes_for_roles,
    scopes_for_route,
)
from craft_worker.auth.types import (
    DEFAULT_AUTH_CONFIG,
    AuthConfig,
    AuthFailure,
    AuthFailureReason,
    AuthResult,
    AuthSuccess,
    Principal,
    RateLimitFailure,
    load_auth_config,
)
from craft_worker.auth.verifier import TokenVerifier, classify

__all__ = [
    "DEFAULT_AUTH_CONFIG",
    "ROLES",
    "AuthConfig",
    "AuthFailure",
    "AuthFailureReason",
    "AuthGuard",
    "AuthResult",
    "AuthSuccess",
    "Principal",
    "RateLimitFailure",
    "RateLimitResult",
    "RateLimiter",
    "RoleCatalogue",
    "RoleDefinition",
    "TokenVerifier",
    "bearer_token",
    "classify",
    "has_all_scopes",
    "has_role",
    "has_scope",
    "load_auth_config",
    "load_role_catalogue",
    "normalise_path",
    "principal_from_claims",
    "scopes_for_roles",
    "scopes_for_route",
]

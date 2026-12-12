//! The authentication module.
//!
//! This is the Rust half of the shared authentication contract that lives
//! in `packages/auth-core`. The other three runtimes implement the same
//! rules, so a token accepted in one service is accepted in all of them.
//!
//! The pieces are:
//!
//! - [`types`] — the claims, the principal, the configuration and the
//!   reasons a token may be refused.
//! - [`rbac`] — the role catalogue and the route scope lookup.
//! - [`rate_limit`] — the token bucket the requests are metered with.
//! - [`jwks`] — the cache of the signing keys.
//! - [`verifier`] — the check of a token against those keys.
//! - [`guard`] — the check of a request against the whole contract.

pub mod guard;
pub mod jwks;
pub mod rate_limit;
pub mod rbac;
pub mod types;
pub mod verifier;

use std::sync::OnceLock;

pub use guard::{AuthGuard, GuardResult, bearer_token};
pub use jwks::{JwksCache, JwksDocument, JwksError};
pub use rate_limit::{RateLimitResult, RateLimiter};
pub use rbac::{
    RoleCatalogue, RoleDefinition, normalise_path, principal_from_claims, scopes_for_roles,
    scopes_for_route,
};
pub use types::{
    AccessTokenClaims, Audience, AuthConfig, AuthConfigError, AuthFailure, AuthFailureReason,
    AuthResult, NumericDate, Principal, default_auth_config, load_auth_config,
    load_auth_config_from,
};
pub use verifier::TokenVerifier;

/// The shared role catalogue, as it is written on disk.
///
/// The path is relative to this file, which sits in `apps/lib-rs/src`, so
/// it reaches the shared `packages/auth-core/roles.json`.
const ROLES_JSON: &str = include_str!("../../../packages/auth-core/roles.json");

/// The shared role catalogue.
///
/// The file is the source of truth, so the four runtimes cannot disagree
/// about which scope a role grants. It is parsed once, on first use, and
/// then shared by the whole process.
#[must_use]
pub fn roles() -> &'static RoleCatalogue {
    static CATALOGUE: OnceLock<RoleCatalogue> = OnceLock::new();

    CATALOGUE.get_or_init(|| {
        let file: rbac::RoleCatalogueFile =
            serde_json::from_str(ROLES_JSON).expect("the shared role catalogue is valid JSON");

        RoleCatalogue {
            scopes: file.scopes,
            roles: file.roles,
            route_scopes: file.route_scopes,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalogue_is_read_from_the_shared_file() {
        let catalogue = roles();

        assert!(catalogue.scopes.contains_key("users:read"));
        assert!(catalogue.scopes.contains_key("platform:admin"));
        assert!(catalogue.roles.contains_key("superuser"));
        assert!(catalogue.roles.contains_key("viewer"));
        assert_eq!(
            catalogue.route_scopes.get("GET /v1/users"),
            Some(&vec!["users:read".to_owned()])
        );
        assert_eq!(
            catalogue.route_scopes.get("GET /v1/users/{id}"),
            Some(&vec!["users:read".to_owned()])
        );
    }
}

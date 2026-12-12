//! The guard that authenticates a request and checks its scopes.
//!
//! The token is verified before the handler runs, so an unauthorised
//! request never reaches the business logic. The scope requirement comes
//! from the shared route catalogue, so the contract is the same in every
//! runtime.

use super::rate_limit::{RateLimitResult, RateLimiter};
use super::rbac::scopes_for_route;
use super::types::{AuthFailure, AuthFailureReason, AuthResult, Principal};
use super::verifier::TokenVerifier;

/// The outcome of a guarded request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardResult {
    /// The request may proceed, and runs as this principal.
    Allowed {
        /// The principal the request runs as.
        principal: Principal,
        /// The rate limit the request consumed.
        rate_limit: RateLimitResult,
    },
    /// The request was refused, and the reason is one the shared contract
    /// names.
    Refused(AuthFailure),
    /// The request was refused, because the principal exhausted its rate
    /// limit.
    ///
    /// The rate limit is not one of the shared failure reasons: the shared
    /// runtime reports it as `rate_limited` beside them.
    RateLimited {
        /// The rate limit the request exceeded.
        rate_limit: RateLimitResult,
    },
}

impl GuardResult {
    /// The principal the request runs as, when it may proceed.
    #[must_use]
    pub fn principal(&self) -> Option<&Principal> {
        match self {
            Self::Allowed { principal, .. } => Some(principal),
            _ => None,
        }
    }

    /// The reason the request was refused, when it was one of the shared
    /// failure reasons.
    #[must_use]
    pub fn reason(&self) -> Option<AuthFailureReason> {
        match self {
            Self::Allowed { .. } => None,
            Self::Refused(failure) => Some(failure.reason),
            Self::RateLimited { .. } => None,
        }
    }

    /// Whether the request may proceed.
    #[must_use]
    pub fn is_allowed(&self) -> bool {
        matches!(self, Self::Allowed { .. })
    }
}

/// The guard that authenticates a request and checks its scopes.
#[derive(Debug)]
#[derive(Clone)]
pub struct AuthGuard {
    /// The verifier that checks the tokens.
    verifier: TokenVerifier,
    /// The limiter that keeps the request rate in check.
    limiter: RateLimiter,
}

impl AuthGuard {
    /// Build a guard that verifies with the given verifier.
    ///
    /// The rate limit of the verifier's configuration is applied per
    /// principal.
    #[must_use]
    pub fn new(verifier: TokenVerifier) -> Self {
        let limiter = RateLimiter::new(verifier.config().rate_limit_per_minute);
        Self { verifier, limiter }
    }

    /// Build a guard that verifies with the given verifier and limits with
    /// the given limiter.
    #[must_use]
    pub fn with_limiter(verifier: TokenVerifier, limiter: RateLimiter) -> Self {
        Self { verifier, limiter }
    }

    /// The verifier the guard uses.
    #[must_use]
    pub fn verifier(&self) -> &TokenVerifier {
        &self.verifier
    }

    /// The limiter the guard uses.
    #[must_use]
    pub fn limiter(&self) -> &RateLimiter {
        &self.limiter
    }

    /// Authenticate a request and check its scopes.
    ///
    /// The header is the `Authorization` header, which carries the token
    /// as `Bearer <token>`. The method and the path decide which scopes the
    /// route requires.
    pub async fn authenticate(
        &mut self,
        authorization: Option<&str>,
        method: &str,
        path: &str,
    ) -> GuardResult {
        let Some(token) = bearer_token(authorization) else {
            return GuardResult::Refused(AuthFailure::new(AuthFailureReason::MissingToken));
        };

        let principal = match self.verifier.verify(token).await {
            AuthResult::Ok(principal) => principal,
            AuthResult::Err(failure) => return GuardResult::Refused(failure),
        };

        // The rate limit is applied per principal, so one client cannot
        // exhaust the service's capacity for the others.
        let limit = self.limiter.consume(&principal.subject);
        if !limit.allowed {
            return GuardResult::RateLimited { rate_limit: limit };
        }

        let required = scopes_for_route(method, path, super::roles());
        if !principal.has_all_scopes(&required) {
            return GuardResult::Refused(AuthFailure::with_message(
                AuthFailureReason::InsufficientScope,
                format!("The request requires the scope {}.", required.join(", ")),
            ));
        }

        GuardResult::Allowed {
            principal,
            rate_limit: limit,
        }
    }
}

/// The token an `Authorization` header carries.
///
/// The header holds `Bearer <token>`. A header that names another scheme,
/// or that holds no token, carries none.
#[must_use]
pub fn bearer_token(authorization: Option<&str>) -> Option<&str> {
    let header = authorization?.trim();
    let (scheme, token) = header.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }

    let token = token.trim();
    if token.is_empty() {
        return None;
    }

    Some(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bearer_header_yields_its_token() {
        assert_eq!(
            bearer_token(Some("Bearer abc.def.ghi")),
            Some("abc.def.ghi")
        );
    }

    #[test]
    fn the_scheme_is_matched_without_regard_to_its_case() {
        assert_eq!(
            bearer_token(Some("bearer abc.def.ghi")),
            Some("abc.def.ghi")
        );
        assert_eq!(
            bearer_token(Some("BEARER abc.def.ghi")),
            Some("abc.def.ghi")
        );
    }

    #[test]
    fn another_scheme_carries_no_token() {
        assert_eq!(bearer_token(Some("Basic abc")), None);
    }

    #[test]
    fn a_header_without_a_token_carries_none() {
        assert_eq!(bearer_token(Some("Bearer ")), None);
        assert_eq!(bearer_token(Some("Bearer")), None);
        assert_eq!(bearer_token(Some("")), None);
        assert_eq!(bearer_token(None), None);
    }
}

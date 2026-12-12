//! The verification of the access tokens the platform accepts.
//!
//! A token is checked against the keys of the JWKS endpoint, then against
//! the issuer, the audience and the clock. The reasons a token is refused
//! are the same in every runtime, so a caller sees one contract.

use jsonwebtoken::errors::ErrorKind;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};

use super::jwks::{JwksCache, JwksError};
use super::rbac;
use super::roles;
use super::types::{
    AccessTokenClaims, AuthConfig, AuthFailure, AuthFailureReason, AuthResult, Principal,
};

/// The algorithm the platform signs its tokens with.
const SIGNING_ALGORITHM: Algorithm = Algorithm::RS256;

/// Verifies the access tokens the platform accepts.
///
/// The verifier holds the key cache, so the key set is fetched once and
/// kept.
#[derive(Debug, Clone)]
pub struct TokenVerifier {
    /// The configuration that decides how a token is verified.
    config: AuthConfig,
    /// The cache of the signing keys.
    ///
    /// It is shared by every clone of the verifier, so the key set is
    /// fetched once.
    jwks: std::sync::Arc<JwksCache>,
    /// The key, when it is already known.
    ///
    /// A deployment that points at a key set published somewhere other
    /// than an endpoint, and a test, both supply the key directly.
    fixed_key: Option<DecodingKey>,
}

impl TokenVerifier {
    /// Build a verifier that reads its keys from the configured endpoint.
    #[must_use]
    pub fn new(config: AuthConfig) -> Self {
        let jwks = std::sync::Arc::new(JwksCache::new(config.jwks_uri.clone()));
        Self {
            config,
            jwks,
            fixed_key: None,
        }
    }

    /// Build a verifier that reads its keys from the given cache.
    #[must_use]
    pub fn with_cache(config: AuthConfig, jwks: JwksCache) -> Self {
        Self {
            config,
            jwks: std::sync::Arc::new(jwks),
            fixed_key: None,
        }
    }

    /// Build a verifier that uses the given key.
    ///
    /// This is how a test supplies a key, and how a deployment points at
    /// a key set published somewhere other than an endpoint.
    #[must_use]
    pub fn with_key(config: AuthConfig, key: DecodingKey) -> Self {
        let jwks = std::sync::Arc::new(JwksCache::new(config.jwks_uri.clone()));
        Self {
            config,
            jwks,
            fixed_key: Some(key),
        }
    }

    /// The configuration the verifier uses.
    #[must_use]
    pub fn config(&self) -> &AuthConfig {
        &self.config
    }

    /// The cache of the signing keys.
    #[must_use]
    pub fn jwks(&self) -> &JwksCache {
        &self.jwks
    }

    /// Verify a bearer token and build the principal it describes.
    ///
    /// The token is verified before the handler runs, so an unauthorised
    /// request never reaches the business logic.
    pub async fn verify(&self, token: &str) -> AuthResult {
        let header = match decode_header(token) {
            Ok(header) => header,
            Err(_) => return refuse(AuthFailureReason::InvalidToken),
        };

        // Only RS256 is accepted, so a token that asks for another
        // algorithm never reaches the signature check.
        if header.alg != SIGNING_ALGORITHM {
            return refuse(AuthFailureReason::InvalidToken);
        }

        // A known key is used directly; otherwise the key set is read
        // from the endpoint.
        let key = match &self.fixed_key {
            Some(key) => key.clone(),
            None => match self.jwks.key(header.kid.as_deref()).await {
                Ok(key) => key,
                Err(JwksError::UnknownKey(_)) => {
                    return refuse(AuthFailureReason::InvalidToken);
                }
                Err(_) => return refuse(AuthFailureReason::InvalidToken),
            },
        };

        let validation = self.validation();
        match decode::<AccessTokenClaims>(token, &key, &validation) {
            Ok(data) => self.to_principal(data.claims),
            Err(error) => refuse(classify(&error)),
        }
    }

    /// The validation the verifier applies.
    ///
    /// The clock skew of the configuration is the tolerance of the expiry
    /// and the not-before check.
    fn validation(&self) -> Validation {
        let mut validation = Validation::new(SIGNING_ALGORITHM);
        validation.leeway = self.config.clock_skew_seconds;
        validation.validate_exp = true;
        validation.validate_nbf = true;
        validation.set_issuer(&[self.config.issuer.as_str()]);
        validation.set_audience(&[self.config.audience.as_str()]);
        validation.required_spec_claims = ["exp".to_owned()].into_iter().collect();
        validation
    }

    /// Build the principal from the verified claims.
    fn to_principal(&self, claims: AccessTokenClaims) -> AuthResult {
        // The account the token was minted for must still be active.
        if let Some(status) = &claims.status
            && status != "active"
        {
            return refuse(AuthFailureReason::InactiveUser);
        }

        AuthResult::Ok(rbac::principal_from_claims(&claims, roles()))
    }
}

/// The key the verifier uses, when the key is given directly.
///
/// This is the path a test takes, and the path a deployment takes when the
/// key set is published somewhere else than an endpoint.
impl TokenVerifier {
    /// Verify a token against a key that is already known.
    ///
    /// The token is checked against the issuer, the audience and the clock
    /// in the same way as a token that is checked against the endpoint.
    pub fn verify_with_key(&self, token: &str, key: &DecodingKey) -> AuthResult {
        let validation = self.validation();
        match decode::<AccessTokenClaims>(token, key, &validation) {
            Ok(data) => self.to_principal(data.claims),
            Err(error) => refuse(classify(&error)),
        }
    }
}

/// Build the refusal the shared runtime pairs with a reason.
fn refuse(reason: AuthFailureReason) -> AuthResult {
    AuthResult::Err(AuthFailure::new(reason))
}

/// Turn a verification error into the reason the caller acts on.
///
/// The reasons are stable, so the same failure is reported the same way in
/// every runtime.
#[must_use]
pub fn classify(error: &jsonwebtoken::errors::Error) -> AuthFailureReason {
    match error.kind() {
        ErrorKind::ExpiredSignature => AuthFailureReason::ExpiredToken,
        ErrorKind::ImmatureSignature => AuthFailureReason::NotYetValid,
        ErrorKind::InvalidIssuer => AuthFailureReason::WrongIssuer,
        ErrorKind::InvalidAudience => AuthFailureReason::WrongAudience,
        _ => AuthFailureReason::InvalidToken,
    }
}

/// The principal a token describes, when the token carries a known role.
///
/// This is a convenience for a caller that already trusts the token.
#[must_use]
pub fn principal_for(claims: &AccessTokenClaims) -> Principal {
    rbac::principal_from_claims(claims, roles())
}

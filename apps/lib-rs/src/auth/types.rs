//! The authentication contract.
//!
//! These types mirror `packages/auth-core/src/types.ts`, so a token that
//! one runtime accepts is accepted in all of them. The names are the Rust
//! spelling of the TypeScript ones.

use std::collections::HashMap;
use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer, ser::SerializeSeq};

/// The claims a Craft access token carries.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AccessTokenClaims {
    /// Subject: the user's identifier.
    #[serde(default)]
    pub sub: String,
    /// The user's email address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// The user's display name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The roles the user holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roles: Option<Vec<String>>,
    /// The scopes granted directly on the token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// The tenant the user operates in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
    /// The status of the account the token was minted for.
    ///
    /// This is an extension beyond the shared contract: the TypeScript
    /// runtime learns the status from the user table instead. A token that
    /// carries a status other than `active` is refused with
    /// [`AuthFailureReason::InactiveUser`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// Issued-at, in seconds since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iat: Option<NumericDate>,
    /// Expiry, in seconds since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exp: Option<NumericDate>,
    /// Not-before, in seconds since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nbf: Option<NumericDate>,
    /// The token's unique identifier, used for revocation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jti: Option<String>,
    /// The issuer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iss: Option<String>,
    /// The audience.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aud: Option<Audience>,
}

/// A numeric date claim, such as `exp` or `nbf`.
///
/// The claim may be absent, hold a number, or hold something that is not a
/// number at all. The last case is kept, because the shared runtime reports
/// it as a failed claim rather than as a malformed token.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum NumericDate {
    /// The claim holds a number of seconds since the epoch.
    Seconds(f64),
    /// The claim is present but does not hold a number.
    Malformed,
    /// The claim is not present, or is explicitly null.
    Absent,
}

impl NumericDate {
    /// Build a date from a whole number of seconds since the epoch.
    #[must_use]
    pub fn seconds(value: u64) -> Self {
        Self::Seconds(value as f64)
    }
}

impl Serialize for NumericDate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Seconds(value) if value.is_finite() && value.fract() == 0.0 && *value >= 0.0 => {
                serializer.serialize_u64(*value as u64)
            }
            Self::Seconds(value) => serializer.serialize_f64(*value),
            Self::Malformed => serializer.serialize_none(),
            Self::Absent => serializer.serialize_none(),
        }
    }
}

impl<'de> Deserialize<'de> for NumericDate {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(match value {
            serde_json::Value::Number(number) => {
                if let Some(seconds) = number.as_u64() {
                    Self::Seconds(seconds as f64)
                } else if let Some(seconds) = number.as_f64() {
                    Self::Seconds(seconds)
                } else {
                    Self::Malformed
                }
            }
            // A claim that is present but null says nothing, so it is
            // treated as absent.
            serde_json::Value::Null => Self::Absent,
            _ => Self::Malformed,
        })
    }
}

/// The audience of a token, which may name one or several parties.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Audience {
    /// The token is for a single audience.
    One(String),
    /// The token is for several audiences.
    Many(Vec<String>),
}

impl Audience {
    /// Whether the audience names the given party.
    #[must_use]
    pub fn contains(&self, expected: &str) -> bool {
        match self {
            Self::One(audience) => audience == expected,
            Self::Many(audiences) => audiences.iter().any(|audience| audience == expected),
        }
    }
}

impl Serialize for Audience {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::One(audience) => serializer.serialize_str(audience),
            Self::Many(audiences) => {
                serializer
                    .serialize_seq(Some(audiences.len()))
                    .and_then(|mut seq| {
                        for audience in audiences {
                            seq.serialize_element(audience)?;
                        }
                        seq.end()
                    })
            }
        }
    }
}

impl<'de> Deserialize<'de> for Audience {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        match value {
            serde_json::Value::String(audience) => Ok(Self::One(audience)),
            serde_json::Value::Array(audiences) => {
                let mut names = Vec::with_capacity(audiences.len());
                for audience in audiences {
                    match audience {
                        serde_json::Value::String(audience) => names.push(audience),
                        _ => {
                            return Err(serde::de::Error::custom(
                                "\"aud\" claim must be a string or an array of strings",
                            ));
                        }
                    }
                }
                Ok(Self::Many(names))
            }
            _ => Err(serde::de::Error::custom(
                "\"aud\" claim must be a string or an array of strings",
            )),
        }
    }
}

/// The principal a request runs as.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Principal {
    /// The user's identifier.
    pub subject: String,
    /// The user's email address.
    pub email: Option<String>,
    /// The roles the user holds.
    pub roles: Vec<String>,
    /// The scopes the user effectively holds, after the roles are expanded.
    pub scopes: Vec<String>,
    /// The tenant the user operates in.
    pub tenant: Option<String>,
}

impl Principal {
    /// Whether the principal holds a scope.
    ///
    /// An empty requirement is always held, which is how the catalogue
    /// describes a route that is open to every caller.
    #[must_use]
    pub fn has_scope(&self, required: &str) -> bool {
        if required.is_empty() {
            return true;
        }
        self.scopes.iter().any(|scope| scope == required)
    }

    /// Whether the principal holds every one of the required scopes.
    #[must_use]
    pub fn has_all_scopes(&self, required: &[String]) -> bool {
        required.iter().all(|scope| self.has_scope(scope))
    }

    /// Whether the principal holds a role.
    #[must_use]
    pub fn has_role(&self, role: &str) -> bool {
        self.roles.iter().any(|held| held == role)
    }
}

/// The configuration that decides how a token is verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthConfig {
    /// The expected issuer.
    pub issuer: String,
    /// The expected audience.
    pub audience: String,
    /// The URL of the JWKS endpoint.
    pub jwks_uri: String,
    /// How long an access token lives, in seconds.
    pub access_token_ttl_seconds: u64,
    /// How long a refresh token lives, in seconds.
    pub refresh_token_ttl_seconds: u64,
    /// How many requests a principal may make per minute.
    pub rate_limit_per_minute: u32,
    /// The clock skew tolerated when checking the expiry, in seconds.
    pub clock_skew_seconds: u64,
}

/// The configuration used when nothing else is set.
///
/// The values are the ones `packages/auth-core` declares. The strings are
/// built on first use, because a `String` cannot be built in a constant.
pub fn default_auth_config() -> AuthConfig {
    AuthConfig {
        issuer: "https://auth.craft.local".to_owned(),
        audience: "craft-api".to_owned(),
        jwks_uri: "http://localhost:8085/.well-known/jwks.json".to_owned(),
        access_token_ttl_seconds: 900,
        refresh_token_ttl_seconds: 60 * 60 * 24 * 30,
        rate_limit_per_minute: 120,
        clock_skew_seconds: 30,
    }
}

/// Why a token was refused.
///
/// The reasons are stable, so the same failure is reported the same way in
/// every runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthFailureReason {
    /// No token was presented.
    MissingToken,
    /// The token could not be verified.
    InvalidToken,
    /// The token has expired.
    ExpiredToken,
    /// The token is not valid yet.
    NotYetValid,
    /// The token was issued by another party.
    WrongIssuer,
    /// The token is for another audience.
    WrongAudience,
    /// The principal does not hold the scopes the route requires.
    InsufficientScope,
    /// The account the token was minted for is not active.
    InactiveUser,
}

impl AuthFailureReason {
    /// The stable name of the reason.
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::MissingToken => "missing_token",
            Self::InvalidToken => "invalid_token",
            Self::ExpiredToken => "expired_token",
            Self::NotYetValid => "not_yet_valid",
            Self::WrongIssuer => "wrong_issuer",
            Self::WrongAudience => "wrong_audience",
            Self::InsufficientScope => "insufficient_scope",
            Self::InactiveUser => "inactive_user",
        }
    }

    /// The message the shared runtime pairs with the reason.
    #[must_use]
    pub fn message(&self) -> &'static str {
        match self {
            Self::MissingToken => "An access token is required.",
            Self::InvalidToken => "The access token could not be verified.",
            Self::ExpiredToken => "The access token has expired.",
            Self::NotYetValid => "The access token is not valid yet.",
            Self::WrongIssuer => "The access token was issued by another party.",
            Self::WrongAudience => "The access token is for another audience.",
            Self::InsufficientScope => "The request requires the scope it is guarded by.",
            Self::InactiveUser => "The account is not active.",
        }
    }
}

impl fmt::Display for AuthFailureReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// A refusal, with the reason and the message that describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthFailure {
    /// Why the request was refused.
    pub reason: AuthFailureReason,
    /// The message that describes the refusal.
    pub message: String,
}

impl AuthFailure {
    /// Build a refusal with the message the shared runtime pairs with the
    /// reason.
    #[must_use]
    pub fn new(reason: AuthFailureReason) -> Self {
        Self {
            reason,
            message: reason.message().to_owned(),
        }
    }

    /// Build a refusal with a message of its own.
    #[must_use]
    pub fn with_message(reason: AuthFailureReason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
        }
    }
}

/// The outcome of an authentication attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthResult {
    /// The token was verified and describes this principal.
    Ok(Principal),
    /// The token was refused.
    Err(AuthFailure),
}

/// The configuration could not be read.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{key} must be an integer, got \"{value}\"")]
pub struct AuthConfigError {
    /// The environment key that holds the bad value.
    pub key: &'static str,
    /// The value that was found.
    pub value: String,
}

/// Read the authentication configuration from the environment.
///
/// The configuration is validated once, so a misconfigured deployment fails
/// at boot rather than at the first request.
pub fn load_auth_config() -> Result<AuthConfig, AuthConfigError> {
    let source: HashMap<String, String> = std::env::vars().collect();
    load_auth_config_from(&source)
}

/// Read the authentication configuration from a source of environment
/// variables.
///
/// The source is passed in, so the configuration can be read from a map in
/// a test as well as from the process environment.
pub fn load_auth_config_from(
    source: &HashMap<String, String>,
) -> Result<AuthConfig, AuthConfigError> {
    let defaults = default_auth_config();

    Ok(AuthConfig {
        issuer: string_value(source, "AUTH_ISSUER", &defaults.issuer),
        audience: string_value(source, "AUTH_AUDIENCE", &defaults.audience),
        jwks_uri: string_value(source, "AUTH_JWKS_URI", &defaults.jwks_uri),
        access_token_ttl_seconds: number_value(
            source,
            "AUTH_ACCESS_TOKEN_TTL_SECONDS",
            defaults.access_token_ttl_seconds,
        )?,
        refresh_token_ttl_seconds: number_value(
            source,
            "AUTH_REFRESH_TOKEN_TTL_SECONDS",
            defaults.refresh_token_ttl_seconds,
        )?,
        rate_limit_per_minute: number_value(
            source,
            "AUTH_RATE_LIMIT_PER_MINUTE",
            u64::from(defaults.rate_limit_per_minute),
        )? as u32,
        clock_skew_seconds: number_value(
            source,
            "AUTH_CLOCK_SKEW_SECONDS",
            defaults.clock_skew_seconds,
        )?,
    })
}

/// Read a string setting, falling back to the default.
fn string_value(source: &HashMap<String, String>, key: &str, fallback: &str) -> String {
    match source.get(key) {
        Some(value) if !value.is_empty() => value.clone(),
        _ => fallback.to_owned(),
    }
}

/// Read a numeric setting, falling back to the default.
///
/// The value is read the way `Number.parseInt` reads it, so a trailing
/// suffix is ignored but a value that does not start with a number is
/// refused.
fn number_value(
    source: &HashMap<String, String>,
    key: &'static str,
    fallback: u64,
) -> Result<u64, AuthConfigError> {
    let Some(raw) = source.get(key) else {
        return Ok(fallback);
    };
    if raw.is_empty() {
        return Ok(fallback);
    }

    match parse_int_prefix(raw) {
        Some(value) if value >= 0 => Ok(value as u64),
        _ => Err(AuthConfigError {
            key,
            value: raw.clone(),
        }),
    }
}

/// Parse the leading integer of a string, the way `Number.parseInt` does.
fn parse_int_prefix(raw: &str) -> Option<i64> {
    let trimmed = raw.trim_start();
    let bytes = trimmed.as_bytes();
    let mut index = 0;
    let mut negative = false;

    if matches!(bytes.first(), Some(b'+') | Some(b'-')) {
        negative = bytes[0] == b'-';
        index = 1;
    }

    let start = index;
    let mut value: i64 = 0;
    while index < bytes.len() && bytes[index].is_ascii_digit() {
        value = value
            .checked_mul(10)?
            .checked_add(i64::from(bytes[index] - b'0'))?;
        index += 1;
    }

    if index == start {
        return None;
    }

    Some(if negative { -value } else { value })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_apply_when_the_environment_is_empty() {
        let config = load_auth_config_from(&HashMap::new()).unwrap();

        assert_eq!(config.issuer, default_auth_config().issuer);
        assert_eq!(config.audience, default_auth_config().audience);
        assert_eq!(config.jwks_uri, default_auth_config().jwks_uri);
        assert_eq!(
            config.access_token_ttl_seconds,
            default_auth_config().access_token_ttl_seconds
        );
        assert_eq!(
            config.refresh_token_ttl_seconds,
            default_auth_config().refresh_token_ttl_seconds
        );
        assert_eq!(
            config.rate_limit_per_minute,
            default_auth_config().rate_limit_per_minute
        );
        assert_eq!(
            config.clock_skew_seconds,
            default_auth_config().clock_skew_seconds
        );
    }

    #[test]
    fn the_environment_overrides_the_defaults() {
        let source = HashMap::from([
            (
                "AUTH_ISSUER".to_owned(),
                "https://idp.example.com".to_owned(),
            ),
            ("AUTH_AUDIENCE".to_owned(), "other-api".to_owned()),
            ("AUTH_RATE_LIMIT_PER_MINUTE".to_owned(), "600".to_owned()),
        ]);

        let config = load_auth_config_from(&source).unwrap();

        assert_eq!(config.issuer, "https://idp.example.com");
        assert_eq!(config.audience, "other-api");
        assert_eq!(config.rate_limit_per_minute, 600);
    }

    #[test]
    fn a_value_that_is_not_a_number_is_refused() {
        let source = HashMap::from([("AUTH_RATE_LIMIT_PER_MINUTE".to_owned(), "many".to_owned())]);

        let error = load_auth_config_from(&source).unwrap_err();

        assert_eq!(error.key, "AUTH_RATE_LIMIT_PER_MINUTE");
        assert!(
            error.to_string().contains("must be an integer"),
            "unexpected message: {error}"
        );
    }

    #[test]
    fn the_reasons_keep_their_shared_names() {
        assert_eq!(AuthFailureReason::MissingToken.as_str(), "missing_token");
        assert_eq!(AuthFailureReason::InvalidToken.as_str(), "invalid_token");
        assert_eq!(AuthFailureReason::ExpiredToken.as_str(), "expired_token");
        assert_eq!(AuthFailureReason::NotYetValid.as_str(), "not_yet_valid");
        assert_eq!(AuthFailureReason::WrongIssuer.as_str(), "wrong_issuer");
        assert_eq!(AuthFailureReason::WrongAudience.as_str(), "wrong_audience");
        assert_eq!(
            AuthFailureReason::InsufficientScope.as_str(),
            "insufficient_scope"
        );
        assert_eq!(AuthFailureReason::InactiveUser.as_str(), "inactive_user");
    }

    #[test]
    fn an_audience_may_name_one_or_several_parties() {
        let single: Audience = serde_json::from_str("\"craft-api\"").unwrap();
        let many: Audience = serde_json::from_str("[\"craft-api\",\"other\"]").unwrap();

        assert!(single.contains("craft-api"));
        assert!(!single.contains("other"));
        assert!(many.contains("craft-api"));
        assert!(many.contains("other"));
        assert!(!many.contains("missing"));
    }

    #[test]
    fn a_malformed_numeric_date_is_kept() {
        let claims: AccessTokenClaims =
            serde_json::from_str(r#"{"sub":"u","exp":"soon","nbf":null}"#).unwrap();

        // A value that is not a number is malformed, while a null claim is
        // the same as no claim at all.
        assert_eq!(claims.exp, Some(NumericDate::Malformed));
        assert_eq!(claims.nbf, None);
    }

    #[test]
    fn numeric_dates_survive_a_round_trip() {
        let claims = AccessTokenClaims {
            sub: "user-1".to_owned(),
            exp: Some(NumericDate::seconds(1_700_000_000)),
            nbf: Some(NumericDate::seconds(1_600_000_000)),
            ..AccessTokenClaims::default()
        };

        let encoded = serde_json::to_string(&claims).unwrap();
        let decoded: AccessTokenClaims = serde_json::from_str(&encoded).unwrap();

        assert_eq!(decoded.exp, Some(NumericDate::Seconds(1_700_000_000.0)));
        assert_eq!(decoded.nbf, Some(NumericDate::Seconds(1_600_000_000.0)));
    }
}

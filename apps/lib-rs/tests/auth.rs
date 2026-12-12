//! The integration tests for the authentication module.
//!
//! The tests sign their own tokens, so they need no identity provider.

use jsonwebtoken::{DecodingKey, EncodingKey, Header, encode};

use craft_lib_rs::auth::{
    AuthConfig, AuthFailureReason, AuthGuard, AuthResult, GuardResult, RateLimiter, TokenVerifier,
};

/// The key the tests sign with.
///
/// The key comes from the file the identity provider writes, so the test
/// signs with the same key the services trust. The path follows the
/// environment file, so the suite runs against the running stack.
fn read_test_key() -> (String, String) {
    let path = std::env::var("TEST_KEY_PATH")
        .unwrap_or_else(|_| "tests/data/test-key-pkcs1.pem".to_owned());

    let private_key = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read the key at {path}: {error}"));

    (private_key, "craft-test-key".to_owned())
}

/// The decoding key for the verifier.
///
/// The public key is read from its own file, because the private key is
/// in the PKCS 1 form the library signs with.
fn decoding_key(_private_key_pem: &str) -> DecodingKey {
    let path = std::env::var("TEST_PUBLIC_KEY_PATH")
        .unwrap_or_else(|_| "tests/data/test-key.pub.pem".to_owned());

    let public_key = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read the public key at {path}: {error}"));

    DecodingKey::from_rsa_pem(public_key.as_bytes()).expect("build the decoding key")
}

/// The configuration the tests use.
fn test_config() -> AuthConfig {
    AuthConfig {
        issuer: "https://auth.test.local".to_owned(),
        audience: "craft-api".to_owned(),
        jwks_uri: "http://127.0.0.1:1/.well-known/jwks.json".to_owned(),
        access_token_ttl_seconds: 900,
        refresh_token_ttl_seconds: 2_592_000,
        rate_limit_per_minute: 120,
        clock_skew_seconds: 0,
    }
}

/// Sign a token with the given claims.
///
/// The claims are placed in the payload, and the issuer, the audience and
/// the expiry are set from the arguments, so a test can override any of
/// them.
fn sign(
    private_key_pem: &str,
    kid: &str,
    issuer: &str,
    audience: &str,
    expires_in: i64,
    roles: &[&str],
) -> String {
    let now = chrono::Utc::now().timestamp();

    let mut claims = serde_json::Map::new();
    claims.insert("sub".to_owned(), serde_json::json!("user-1"));
    claims.insert("email".to_owned(), serde_json::json!("ada@example.com"));
    claims.insert("roles".to_owned(), serde_json::json!(roles));
    claims.insert("iss".to_owned(), serde_json::json!(issuer));
    claims.insert("aud".to_owned(), serde_json::json!(audience));
    claims.insert("iat".to_owned(), serde_json::json!(now));
    claims.insert("exp".to_owned(), serde_json::json!(now + expires_in));

    let mut header = Header::new(jsonwebtoken::Algorithm::RS256);
    header.kid = Some(kid.to_owned());

    encode(
        &header,
        &serde_json::Value::Object(claims),
        &EncodingKey::from_rsa_pem(private_key_pem.as_bytes()).expect("build encoding key"),
    )
    .expect("sign token")
}

/// A verifier that trusts the given key directly.
fn verifier_for(private_key_pem: &str) -> TokenVerifier {
    // The key is given directly, so the verifier does not reach the
    // network during the tests.
    TokenVerifier::with_key(test_config(), decoding_key(private_key_pem))
}

#[test]
fn accepts_a_valid_token() {
    let (private_key, kid) = read_test_key();
    let verifier = verifier_for(&private_key);
    let key = decoding_key(&private_key);

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &["viewer"],
    );

    let result = verifier.verify_with_key(&token, &key);

    assert!(matches!(result, AuthResult::Ok(_)), "the token was refused");

    if let AuthResult::Ok(principal) = result {
        assert_eq!(principal.subject, "user-1");
        assert_eq!(principal.email, Some("ada@example.com".to_owned()));
        assert_eq!(principal.roles, vec!["viewer".to_owned()]);
        assert!(principal.scopes.contains(&"users:read".to_owned()));
    }
}

#[test]
fn expands_the_roles_into_scopes() {
    let (private_key, kid) = read_test_key();
    let verifier = verifier_for(&private_key);
    let key = decoding_key(&private_key);

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &["superuser"],
    );

    let result = verifier.verify_with_key(&token, &key);

    if let AuthResult::Ok(principal) = result {
        assert!(principal.scopes.contains(&"platform:admin".to_owned()));
        assert!(principal.scopes.len() > 5);
    } else {
        panic!("the token was refused");
    }
}

#[test]
fn refuses_an_expired_token() {
    let (private_key, kid) = read_test_key();
    let verifier = verifier_for(&private_key);
    let key = decoding_key(&private_key);

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        -3600,
        &["viewer"],
    );

    let result = verifier.verify_with_key(&token, &key);

    match result {
        AuthResult::Err(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::ExpiredToken);
        }
        AuthResult::Ok(_) => panic!("the expired token was accepted"),
    }
}

#[test]
fn refuses_a_token_from_another_issuer() {
    let (private_key, kid) = read_test_key();
    let verifier = verifier_for(&private_key);

    let token = sign(
        &private_key,
        &kid,
        "https://evil.test.local",
        "craft-api",
        900,
        &["viewer"],
    );

    let result = verifier.verify_with_key(&token, &decoding_key(&private_key));

    match result {
        AuthResult::Err(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::WrongIssuer);
        }
        AuthResult::Ok(_) => panic!("the token was accepted"),
    }
}

#[test]
fn refuses_a_token_for_another_audience() {
    let (private_key, kid) = read_test_key();
    let verifier = verifier_for(&private_key);
    let key = decoding_key(&private_key);

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "another-api",
        900,
        &["viewer"],
    );

    let result = verifier.verify_with_key(&token, &key);

    match result {
        AuthResult::Err(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::WrongAudience);
        }
        AuthResult::Ok(_) => panic!("the token was accepted"),
    }
}

#[test]
fn refuses_a_token_signed_by_another_key() {
    let (private_key, kid) = read_test_key();

    let verifier = verifier_for(&private_key);

    // The token is signed with a different key, so it is refused.
    let other_path = "tests/data/other-key-pkcs1.pem";
    let other_key = std::fs::read_to_string(other_path)
        .unwrap_or_else(|error| panic!("read the key at {other_path}: {error}"));

    let token = sign(
        &other_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &["viewer"],
    );

    let result = verifier.verify_with_key(&token, &decoding_key(&private_key));

    assert!(
        matches!(result, AuthResult::Err(_)),
        "the token was accepted"
    );
}

#[test]
fn refuses_a_malformed_token() {
    let (private_key, _) = read_test_key();
    let verifier = verifier_for(&private_key);

    let result = verifier.verify_with_key("not-a-token", &decoding_key(&private_key));

    match result {
        AuthResult::Err(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::InvalidToken);
        }
        AuthResult::Ok(_) => panic!("the token was accepted"),
    }
}

#[tokio::test]
async fn refuses_a_request_without_a_token() {
    let (private_key, _) = read_test_key();
    let mut guard = AuthGuard::with_limiter(verifier_for(&private_key), RateLimiter::new(120));

    let result = guard.authenticate(None, "GET", "/v1/users").await;

    match result {
        GuardResult::Refused(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::MissingToken);
        }
        _ => panic!("the request was allowed"),
    }
}

#[tokio::test]
async fn refuses_a_caller_without_the_required_scope() {
    let (private_key, kid) = read_test_key();
    let mut guard = AuthGuard::with_limiter(verifier_for(&private_key), RateLimiter::new(120));

    // A caller with no role holds no scope at all.
    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &[],
    );

    let result = guard
        .authenticate(Some(&format!("Bearer {token}")), "GET", "/v1/users")
        .await;

    match result {
        GuardResult::Refused(failure) => {
            assert_eq!(failure.reason, AuthFailureReason::InsufficientScope);
        }
        _ => panic!("the request was allowed"),
    }
}

#[tokio::test]
async fn allows_a_caller_with_the_required_scope() {
    let (private_key, kid) = read_test_key();
    let mut guard = AuthGuard::with_limiter(verifier_for(&private_key), RateLimiter::new(120));

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &["viewer"],
    );

    let result = guard
        .authenticate(Some(&format!("Bearer {token}")), "GET", "/v1/users")
        .await;

    assert!(result.is_allowed(), "the request was refused");
}

#[tokio::test]
async fn enforces_the_rate_limit() {
    let (private_key, kid) = read_test_key();
    let mut guard = AuthGuard::with_limiter(verifier_for(&private_key), RateLimiter::new(2));

    let token = sign(
        &private_key,
        &kid,
        "https://auth.test.local",
        "craft-api",
        900,
        &["viewer"],
    );
    let header = format!("Bearer {token}");

    assert!(
        guard
            .authenticate(Some(&header), "GET", "/v1/users")
            .await
            .is_allowed()
    );
    assert!(
        guard
            .authenticate(Some(&header), "GET", "/v1/users")
            .await
            .is_allowed()
    );

    let third = guard.authenticate(Some(&header), "GET", "/v1/users").await;
    assert!(
        matches!(third, GuardResult::RateLimited { .. }),
        "the request was allowed"
    );
}

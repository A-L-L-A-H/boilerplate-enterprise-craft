//! The cache of signing keys, fetched from a JWKS endpoint.
//!
//! The keys come from a JWKS endpoint, so a key rotation does not require a
//! restart: an unknown key id makes the client fetch the set again.

use std::collections::HashMap;
use std::sync::RwLock;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::DecodingKey;
use serde::Deserialize;
use sha2::{Digest, Sha256};

/// The default lifetime of the cached key set.
const DEFAULT_CACHE_MAX_AGE: Duration = Duration::from_secs(600);

/// The default period the cache waits before it fetches the set again after
/// an unknown key id.
const DEFAULT_COOLDOWN: Duration = Duration::from_secs(30);

/// The default timeout of one fetch.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(5);

/// The JWKS endpoint could not be read or understood.
#[derive(Debug, thiserror::Error)]
pub enum JwksError {
    /// The endpoint could not be reached.
    #[error("the JWKS endpoint could not be reached: {0}")]
    Unreachable(String),
    /// The endpoint answered with something that is not a key set.
    #[error("the JWKS endpoint did not answer with a key set: {0}")]
    Malformed(String),
    /// The key set holds no key that matches the token.
    #[error("the JWKS endpoint holds no key with the id \"{0}\"")]
    UnknownKey(String),
}

/// A JSON Web Key Set, as it is published by an identity provider.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct JwksDocument {
    /// The keys the set holds.
    #[serde(default)]
    pub keys: Vec<serde_json::Value>,
}

/// An RSA key of a key set.
#[derive(Debug, Clone, Deserialize)]
struct RsaJwk {
    /// The kind of the key.
    kty: String,
    /// The id of the key.
    #[serde(default)]
    kid: Option<String>,
    /// The modulus of the key.
    n: String,
    /// The public exponent of the key.
    e: String,
}

/// The cached keys, with the moment they were fetched.
#[derive(Debug, Clone)]
struct CacheEntry {
    /// The keys, by their key id.
    keys: HashMap<String, DecodingKey>,
    /// The key of the set, when the set holds exactly one. It answers a
    /// token that names no key id.
    only_key: Option<DecodingKey>,
    /// When the set was fetched.
    fetched_at: Instant,
}

/// A cache of the signing keys a token may be verified with.
///
/// The set is fetched once and kept for a while. A token whose key id is
/// not in the set makes the cache fetch the set again, so a key rotation
/// takes effect without a restart. A cooldown keeps a burst of unknown key
/// ids from hammering the endpoint.
#[derive(Debug)]
pub struct JwksCache {
    /// Where the key set is fetched from.
    uri: String,
    /// How long a fetched set is kept.
    cache_max_age: Duration,
    /// How long the cache waits before it fetches again after an unknown
    /// key id.
    cooldown: Duration,
    /// How long one fetch may take.
    timeout: Duration,
    /// The cached set.
    entry: RwLock<Option<CacheEntry>>,
}



impl JwksCache {
    /// Build a cache that reads from the given endpoint.
    #[must_use]
    pub fn new(uri: impl Into<String>) -> Self {
        Self::with_timings(
            uri,
            DEFAULT_CACHE_MAX_AGE,
            DEFAULT_COOLDOWN,
            DEFAULT_TIMEOUT,
        )
    }

    /// Build a cache with the given lifetimes.
    #[must_use]
    pub fn with_timings(
        uri: impl Into<String>,
        cache_max_age: Duration,
        cooldown: Duration,
        timeout: Duration,
    ) -> Self {
        Self {
            uri: uri.into(),
            cache_max_age,
            cooldown,
            timeout,
            entry: RwLock::new(None),
        }
    }

    /// The endpoint the cache reads from.
    #[must_use]
    pub fn uri(&self) -> &str {
        &self.uri
    }

    /// Forget the cached set, so the next lookup fetches it again.
    pub fn clear(&self) {
        if let Ok(mut entry) = self.entry.write() {
            *entry = None;
        }
    }

    /// The key with the given id.
    ///
    /// The cached set is used when it is still fresh. When the key id is
    /// not in it, the set is fetched again, unless the cache is still
    /// cooling down from an earlier refresh.
    ///
    /// A token that names no key id is verified with the only key of the
    /// set, when the set holds exactly one.
    pub async fn key(&self, kid: Option<&str>) -> Result<DecodingKey, JwksError> {
        if let Some(key) = self.cached_key(kid) {
            return Ok(key);
        }

        let refreshed = self.refresh(kid).await?;

        match kid {
            Some(kid) => match refreshed.keys.get(kid) {
                Some(key) => Ok(key.clone()),
                None => Err(JwksError::UnknownKey(kid.to_owned())),
            },
            None => match &refreshed.only_key {
                Some(key) => Ok(key.clone()),
                None => Err(JwksError::UnknownKey(String::new())),
            },
        }
    }

    /// The key with the given id, if the cached set holds it.
    fn cached_key(&self, kid: Option<&str>) -> Option<DecodingKey> {
        let entry = self.entry.read().ok()?;
        let entry = entry.as_ref()?;
        if entry.fetched_at.elapsed() >= self.cache_max_age {
            return None;
        }

        match kid {
            Some(kid) => entry.keys.get(kid).cloned(),
            None => entry.only_key.clone(),
        }
    }

    /// Whether the cache may fetch the set again after an unknown key id.
    fn may_refresh(&self) -> bool {
        let Ok(entry) = self.entry.read() else {
            return true;
        };
        match entry.as_ref() {
            Some(entry) => entry.fetched_at.elapsed() >= self.cooldown,
            None => true,
        }
    }

    /// Fetch the key set and replace the cached one.
    async fn refresh(&self, kid: Option<&str>) -> Result<CacheEntry, JwksError> {
        if !self.may_refresh() {
            // The cache is cooling down, so the caller is told the key is
            // unknown rather than the endpoint being asked again.
            return Err(match kid {
                Some(kid) => JwksError::UnknownKey(kid.to_owned()),
                None => JwksError::UnknownKey(String::new()),
            });
        }

        let document = self.fetch().await?;
        let entry = parse_keys(&document)?;

        if let Ok(mut cached) = self.entry.write() {
            *cached = Some(entry.clone());
        }

        Ok(entry)
    }

    /// Fetch the key set from the endpoint.
    async fn fetch(&self) -> Result<JwksDocument, JwksError> {
        let client = reqwest::Client::builder()
            .timeout(self.timeout)
            .build()
            .map_err(|error| JwksError::Unreachable(error.to_string()))?;

        let response = client
            .get(&self.uri)
            .header("accept", "application/json, application/jwk-set+json")
            .send()
            .await
            .map_err(|error| JwksError::Unreachable(error.to_string()))?;

        if !response.status().is_success() {
            return Err(JwksError::Unreachable(format!(
                "the JWKS endpoint answered with the status {}",
                response.status()
            )));
        }

        response
            .json::<JwksDocument>()
            .await
            .map_err(|error| JwksError::Malformed(error.to_string()))
    }
}

/// Read the keys of a key set.
///
/// The keys are filed by their key id. A key that names none is filed
/// under its thumbprint, and the set keeps the only key it holds aside, so
/// a token that names no key id can still be verified.
fn parse_keys(document: &JwksDocument) -> Result<CacheEntry, JwksError> {
    let mut keys: HashMap<String, DecodingKey> = HashMap::with_capacity(document.keys.len());
    let mut only_key: Option<DecodingKey> = None;
    let mut key_count = 0usize;

    for value in &document.keys {
        let Ok(jwk) = serde_json::from_value::<RsaJwk>(value.clone()) else {
            // A key set may hold keys of several kinds. A key this
            // runtime cannot use is skipped rather than refused.
            continue;
        };

        if jwk.kty != "RSA" {
            continue;
        }

        let Ok(decoding_key) = DecodingKey::from_rsa_components(&jwk.n, &jwk.e) else {
            continue;
        };

        let kid = jwk
            .kid
            .clone()
            .unwrap_or_else(|| thumbprint(&jwk.n, &jwk.e));
        keys.insert(kid, decoding_key.clone());

        key_count += 1;
        only_key = if key_count == 1 {
            Some(decoding_key)
        } else {
            // The set holds more than one key, so a token that names no
            // key id cannot be verified.
            None
        };
    }

    Ok(CacheEntry {
        keys,
        only_key,
        fetched_at: Instant::now(),
    })
}

/// The thumbprint of a key, used as its id when the key names none.
///
/// The thumbprint is the SHA-256 digest of the canonical form of the key,
/// as RFC 7638 describes it.
fn thumbprint(modulus: &str, exponent: &str) -> String {
    let canonical = format!("{{\"e\":\"{exponent}\",\"kty\":\"RSA\",\"n\":\"{modulus}\"}}");
    let digest = Sha256::digest(canonical.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A key set with one RSA key, as the development identity provider
    /// publishes it.
    fn document() -> JwksDocument {
        JwksDocument {
            keys: vec![serde_json::json!({
                "kty": "RSA",
                "kid": "key-1",
                "alg": "RS256",
                "use": "sig",
                "n": "AQAB",
                "e": "AQAB",
            })],
        }
    }

    #[test]
    fn a_key_set_is_read_by_key_id() {
        let entry = parse_keys(&document()).unwrap();

        assert!(entry.keys.contains_key("key-1"));
        assert!(entry.only_key.is_some());
    }

    #[test]
    fn a_key_that_names_no_id_is_filed_under_its_thumbprint() {
        let document = JwksDocument {
            keys: vec![serde_json::json!({
                "kty": "RSA",
                "n": "AQAB",
                "e": "AQAB",
            })],
        };

        let entry = parse_keys(&document).unwrap();

        assert_eq!(entry.keys.len(), 1);
        assert!(entry.keys.keys().next().unwrap().len() > 10);
    }

    #[test]
    fn a_key_of_another_kind_is_skipped() {
        let document = JwksDocument {
            keys: vec![serde_json::json!({ "kty": "oct", "k": "AAAA" })],
        };

        assert!(parse_keys(&document).unwrap().keys.is_empty());
    }

    #[test]
    fn a_set_with_several_keys_has_no_only_key() {
        let document = JwksDocument {
            keys: vec![
                serde_json::json!({ "kty": "RSA", "kid": "a", "n": "AQAB", "e": "AQAB" }),
                serde_json::json!({ "kty": "RSA", "kid": "b", "n": "AQAC", "e": "AQAB" }),
            ],
        };

        let entry = parse_keys(&document).unwrap();

        assert_eq!(entry.keys.len(), 2);
        assert!(entry.only_key.is_none());
    }
}

//! A rate limiter that keeps its state in the process.
//!
//! The limiter is a token bucket per principal, exactly as the shared
//! runtime implements it. It is deliberately simple and dependency-free,
//! so every runtime behaves the same way. A deployment that runs more than
//! one instance puts a shared limiter in front of them at the edge.

use std::collections::HashMap;
use std::time::Instant;

/// The state of one bucket.
#[derive(Debug, Clone, Copy)]
struct Bucket {
    /// How many tokens are left.
    tokens: f64,
    /// When the bucket was last touched.
    updated_at: Instant,
}

/// The result of a rate limit check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitResult {
    /// Whether the request is allowed.
    pub allowed: bool,
    /// How many tokens are left.
    pub remaining: u32,
    /// How long the caller should wait before retrying, in milliseconds.
    pub retry_after_ms: u64,
    /// The limit that was applied, per minute.
    pub limit: u32,
}

/// A per-key token bucket rate limiter.
#[derive(Debug, Clone)]
pub struct RateLimiter {
    /// The limit applied to every key, per minute.
    limit_per_minute: u32,
    /// The state of every key the limiter has seen.
    buckets: HashMap<String, Bucket>,
}

impl RateLimiter {
    /// How many milliseconds a minute holds.
    const MINUTE_MS: u64 = 60_000;

    /// Build a limiter that allows the given number of requests per minute.
    #[must_use]
    pub fn new(limit_per_minute: u32) -> Self {
        Self {
            limit_per_minute,
            buckets: HashMap::new(),
        }
    }

    /// The limit the limiter applies, per minute.
    #[must_use]
    pub fn limit(&self) -> u32 {
        self.limit_per_minute
    }

    /// Consume a token for a key.
    ///
    /// The key is usually the principal's subject.
    pub fn consume(&mut self, key: &str) -> RateLimitResult {
        self.consume_at(key, Instant::now())
    }

    /// Consume a token for a key, at a given moment.
    ///
    /// The clock is passed in, so the tests do not depend on the wall clock.
    pub fn consume_at(&mut self, key: &str, now: Instant) -> RateLimitResult {
        let limit = f64::from(self.limit_per_minute);

        // The bucket refills continuously, so the allowance per millisecond
        // is the per-minute limit spread over a minute.
        let refill_per_ms = limit / Self::MINUTE_MS as f64;

        let Some(bucket) = self.buckets.get(key).copied() else {
            self.buckets.insert(
                key.to_owned(),
                Bucket {
                    tokens: limit - 1.0,
                    updated_at: now,
                },
            );
            return RateLimitResult {
                allowed: true,
                remaining: self.remaining(limit - 1.0),
                retry_after_ms: Self::MINUTE_MS,
                limit: self.limit_per_minute,
            };
        };

        let elapsed = now.saturating_duration_since(bucket.updated_at).as_millis() as f64;
        let refilled = limit.min(bucket.tokens + elapsed * refill_per_ms);

        if refilled < 1.0 {
            self.buckets.insert(
                key.to_owned(),
                Bucket {
                    tokens: refilled,
                    updated_at: now,
                },
            );

            let wait_ms = ((1.0 - refilled) / refill_per_ms).ceil() as u64;
            return RateLimitResult {
                allowed: false,
                remaining: 0,
                retry_after_ms: wait_ms,
                limit: self.limit_per_minute,
            };
        }

        self.buckets.insert(
            key.to_owned(),
            Bucket {
                tokens: refilled - 1.0,
                updated_at: now,
            },
        );

        RateLimitResult {
            allowed: true,
            remaining: self.remaining(refilled - 1.0),
            retry_after_ms: Self::MINUTE_MS,
            limit: self.limit_per_minute,
        }
    }

    /// The whole number of tokens a bucket holds.
    fn remaining(&self, tokens: f64) -> u32 {
        if !tokens.is_finite() || tokens <= 0.0 {
            return 0;
        }
        tokens.floor() as u32
    }

    /// Forget a key, so a revoked principal stops consuming budget.
    pub fn forget(&mut self, key: &str) {
        self.buckets.remove(key);
    }

    /// Forget every key.
    pub fn reset(&mut self) {
        self.buckets.clear();
    }

    /// Remove the buckets that have not been used for a while.
    ///
    /// Returns how many buckets were removed.
    pub fn prune(&mut self, max_age_ms: u64) -> usize {
        self.prune_at(max_age_ms, Instant::now())
    }

    /// Remove the buckets that have not been used for a while, at a given
    /// moment.
    ///
    /// Returns how many buckets were removed.
    pub fn prune_at(&mut self, max_age_ms: u64, now: Instant) -> usize {
        let mut removed = 0;

        let stale: Vec<String> = self
            .buckets
            .iter()
            .filter(|(_, bucket)| {
                now.saturating_duration_since(bucket.updated_at).as_millis() as u64 > max_age_ms
            })
            .map(|(key, _)| key.clone())
            .collect();

        for key in stale {
            self.buckets.remove(&key);
            removed += 1;
        }

        removed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fixed moment the tests measure from.
    fn base() -> Instant {
        Instant::now()
    }

    #[test]
    fn the_requests_are_allowed_up_to_the_limit() {
        let mut limiter = RateLimiter::new(3);
        let now = base();

        assert!(limiter.consume_at("a", now).allowed);
        assert!(limiter.consume_at("a", now).allowed);
        assert!(limiter.consume_at("a", now).allowed);
        assert!(!limiter.consume_at("a", now).allowed);
    }

    #[test]
    fn every_key_has_its_own_budget() {
        let mut limiter = RateLimiter::new(1);
        let now = base();

        assert!(limiter.consume_at("a", now).allowed);
        assert!(limiter.consume_at("b", now).allowed);
        assert!(!limiter.consume_at("a", now).allowed);
    }

    #[test]
    fn the_bucket_refills_as_time_passes() {
        let mut limiter = RateLimiter::new(60);
        let now = base();

        assert!(limiter.consume_at("a", now).allowed);
        assert!(limiter.consume_at("a", now).allowed);

        // A minute later the bucket is full again.
        let later = now + std::time::Duration::from_secs(60);
        assert!(limiter.consume_at("a", later).allowed);
    }

    #[test]
    fn the_remaining_budget_is_reported() {
        let mut limiter = RateLimiter::new(3);
        let now = base();

        assert_eq!(limiter.consume_at("a", now).remaining, 2);
        assert_eq!(limiter.consume_at("a", now).remaining, 1);
    }

    #[test]
    fn a_key_can_be_forgotten() {
        let mut limiter = RateLimiter::new(1);
        let now = base();

        assert!(limiter.consume_at("a", now).allowed);
        assert!(!limiter.consume_at("a", now).allowed);

        limiter.forget("a");
        assert!(limiter.consume_at("a", now).allowed);
    }

    #[test]
    fn the_idle_buckets_are_pruned() {
        let mut limiter = RateLimiter::new(60);
        let now = base();

        limiter.consume_at("a", now);
        let later = now + std::time::Duration::from_secs(120);

        assert_eq!(limiter.prune_at(60_000, later), 1);
    }
}

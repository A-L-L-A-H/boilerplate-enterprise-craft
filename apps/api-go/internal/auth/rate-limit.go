package auth

import (
	"math"
	"sync"
	"time"
)

// bucket is the state of one token bucket.
type bucket struct {
	// tokens is how many tokens are left.
	tokens float64
	// updatedAt is when the bucket was last touched, in milliseconds
	// since the epoch.
	updatedAt int64
}

// RateLimitResult is the result of a rate limit check.
type RateLimitResult struct {
	// Allowed reports whether the request may proceed.
	Allowed bool
	// Remaining is how many tokens are left.
	Remaining int
	// ResetAt is when the bucket holds a token again, in milliseconds
	// since the epoch.
	ResetAt int64
	// Limit is the limit that was applied, per minute.
	Limit int
}

// RateLimiter is a per-key token bucket rate limiter.
//
// It is deliberately simple and dependency-free, so every runtime
// implements the same behaviour. A deployment that runs more than one
// instance puts a shared limiter in front of them at the edge.
type RateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket

	// limitPerMinute is how many requests a key may make per minute.
	limitPerMinute int
	// now is the clock, in milliseconds since the epoch. It is injectable
	// so the tests do not depend on the wall clock.
	now func() int64
}

// NewRateLimiter builds a rate limiter that allows limitPerMinute requests
// per key per minute.
func NewRateLimiter(limitPerMinute int) *RateLimiter {
	return &RateLimiter{
		buckets:        make(map[string]*bucket),
		limitPerMinute: limitPerMinute,
		now:            currentMillis,
	}
}

// Consume consumes a token for a key.
//
// It reports whether the request is allowed and how much budget is left.
func (l *RateLimiter) Consume(key string) RateLimitResult {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()

	// The bucket refills continuously, so the allowance per millisecond is
	// the per-minute limit spread over a minute.
	refillPerMs := float64(l.limitPerMinute) / 60_000

	current, ok := l.buckets[key]
	if !ok {
		l.buckets[key] = &bucket{tokens: float64(l.limitPerMinute) - 1, updatedAt: now}
		return RateLimitResult{
			Allowed:   true,
			Remaining: l.limitPerMinute - 1,
			ResetAt:   now + 60_000,
			Limit:     l.limitPerMinute,
		}
	}

	elapsed := now - current.updatedAt
	if elapsed < 0 {
		elapsed = 0
	}

	refilled := math.Min(float64(l.limitPerMinute), current.tokens+float64(elapsed)*refillPerMs)

	if refilled < 1 {
		current.tokens = refilled
		current.updatedAt = now

		waitMs := int64(math.Ceil((1 - refilled) / refillPerMs))
		return RateLimitResult{
			Allowed:   false,
			Remaining: 0,
			ResetAt:   now + waitMs,
			Limit:     l.limitPerMinute,
		}
	}

	current.tokens = refilled - 1
	current.updatedAt = now

	return RateLimitResult{
		Allowed:   true,
		Remaining: int(math.Floor(current.tokens)),
		ResetAt:   now + 60_000,
		Limit:     l.limitPerMinute,
	}
}

// Forget drops a key, so a revoked principal stops consuming budget.
func (l *RateLimiter) Forget(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	delete(l.buckets, key)
}

// Reset drops every key.
func (l *RateLimiter) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()

	l.buckets = make(map[string]*bucket)
}

// Prune removes the buckets that have not been used for a while.
//
// It returns how many buckets were removed.
func (l *RateLimiter) Prune(maxAgeMs int64) int {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()

	removed := 0
	for key, current := range l.buckets {
		if now-current.updatedAt > maxAgeMs {
			delete(l.buckets, key)
			removed++
		}
	}

	return removed
}

// currentMillis returns the current time in milliseconds since the epoch.
func currentMillis() int64 {
	return time.Now().UnixMilli()
}

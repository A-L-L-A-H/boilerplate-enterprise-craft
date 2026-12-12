package auth

import "testing"

// newTestLimiter builds a limiter with a clock the test controls.
func newTestLimiter(limitPerMinute int) (*RateLimiter, func(int64)) {
	limiter := NewRateLimiter(limitPerMinute)

	now := int64(0)
	limiter.now = func() int64 { return now }

	return limiter, func(millis int64) { now = millis }
}

func TestRateLimiterAllowsRequestsUpToTheLimit(t *testing.T) {
	limiter, _ := newTestLimiter(3)

	for attempt := 0; attempt < 3; attempt++ {
		if !limiter.Consume("a").Allowed {
			t.Fatalf("attempt %d was refused", attempt)
		}
	}

	if limiter.Consume("a").Allowed {
		t.Fatal("expected the fourth request to be refused")
	}
}

func TestRateLimiterKeepsASeparateBudgetPerKey(t *testing.T) {
	limiter, _ := newTestLimiter(1)

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the first request to be allowed")
	}
	if !limiter.Consume("b").Allowed {
		t.Fatal("expected the second key to have its own budget")
	}
	if limiter.Consume("a").Allowed {
		t.Fatal("expected the first key to be exhausted")
	}
}

func TestRateLimiterRefillsAsTimePasses(t *testing.T) {
	limiter, advance := newTestLimiter(60)

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the first request to be allowed")
	}
	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the second request to be allowed")
	}

	// A minute later the bucket is full again.
	advance(60_000)

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the request to be allowed after the refill")
	}
}

func TestRateLimiterReportsTheRemainingBudget(t *testing.T) {
	limiter, _ := newTestLimiter(3)

	if remaining := limiter.Consume("a").Remaining; remaining != 2 {
		t.Fatalf("expected 2 remaining, got %d", remaining)
	}
	if remaining := limiter.Consume("a").Remaining; remaining != 1 {
		t.Fatalf("expected 1 remaining, got %d", remaining)
	}
}

func TestRateLimiterForgetsAKey(t *testing.T) {
	limiter, _ := newTestLimiter(1)

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the first request to be allowed")
	}
	if limiter.Consume("a").Allowed {
		t.Fatal("expected the second request to be refused")
	}

	limiter.Forget("a")

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the request to be allowed after the key was forgotten")
	}
}

func TestRateLimiterResets(t *testing.T) {
	limiter, _ := newTestLimiter(1)

	limiter.Consume("a")
	limiter.Reset()

	if !limiter.Consume("a").Allowed {
		t.Fatal("expected the request to be allowed after the reset")
	}
}

func TestRateLimiterPrunesTheIdleBuckets(t *testing.T) {
	limiter, advance := newTestLimiter(60)

	limiter.Consume("a")
	advance(120_000)

	if removed := limiter.Prune(60_000); removed != 1 {
		t.Fatalf("expected 1 bucket to be removed, got %d", removed)
	}
}

func TestRateLimiterReportsWhenTheBucketIsFullAgain(t *testing.T) {
	limiter, _ := newTestLimiter(1)

	limiter.Consume("a")

	result := limiter.Consume("a")
	if result.Allowed {
		t.Fatal("expected the request to be refused")
	}
	if result.Remaining != 0 {
		t.Fatalf("expected 0 remaining, got %d", result.Remaining)
	}
	if result.ResetAt <= 0 {
		t.Fatalf("expected a reset time, got %d", result.ResetAt)
	}
	if result.Limit != 1 {
		t.Fatalf("expected the limit 1, got %d", result.Limit)
	}
}

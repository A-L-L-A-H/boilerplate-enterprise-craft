package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// errorBody is the body of a refused request.
type errorBody struct {
	// Code is the machine-readable reason.
	Code string `json:"code"`
	// Message explains the refusal.
	Message string `json:"message"`
}

// testServer builds a handler that is protected by the middleware.
func testServer(t *testing.T, provider *testProvider, limiter *RateLimiter) http.Handler {
	t.Helper()

	config := testConfig(provider.jwksURI())
	middleware := NewMiddleware(NewVerifier(config), limiter)

	mux := http.NewServeMux()
	mux.Handle("/v1/users", middleware.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := PrincipalFromContext(r.Context())
		if !ok {
			t.Error("the handler did not receive a principal")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"subject": principal.Subject})
	})))
	mux.Handle("/v1/users/", middleware.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	return mux
}

// request sends a request to a route with an optional bearer token.
func request(t *testing.T, server http.Handler, method, path, token string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequest(method, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	return do(t, server, req)
}

// do sends a request and returns the recorder.
func do(t *testing.T, server http.Handler, req *http.Request) *httptest.ResponseRecorder {
	t.Helper()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)

	return rec
}

// decodeError reads the error envelope of a refused request.
func decodeError(t *testing.T, rec *httptest.ResponseRecorder) errorBody {
	t.Helper()

	var body errorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error body %q: %v", rec.Body.String(), err)
	}
	return body
}

func TestValidTokenIsAccepted(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	token := provider.sign(t, validClaims())
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestValidTokenCarriesThePrincipal(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	token := provider.sign(t, validClaims())
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	var body struct {
		Subject string `json:"subject"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body.Subject != "user-1" {
		t.Fatalf("expected subject user-1, got %q", body.Subject)
	}
}

func TestExpiredTokenIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["exp"] = time.Now().Add(-time.Hour).Unix()

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonExpiredToken) {
		t.Fatalf("expected code %q, got %q", ReasonExpiredToken, body.Code)
	}
}

func TestExpiredTokenWithinTheClockSkewIsAccepted(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["exp"] = time.Now().Add(-time.Second * 10).Unix()

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestWrongIssuerIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["iss"] = "https://another.auth.test"

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonWrongIssuer) {
		t.Fatalf("expected code %q, got %q", ReasonWrongIssuer, body.Code)
	}
}

func TestWrongAudienceIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["aud"] = "another-api"

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonWrongAudience) {
		t.Fatalf("expected code %q, got %q", ReasonWrongAudience, body.Code)
	}
}

func TestTokenNotYetValidIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["nbf"] = time.Now().Add(time.Hour).Unix()

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonNotYetValid) {
		t.Fatalf("expected code %q, got %q", ReasonNotYetValid, body.Code)
	}
}

func TestInsufficientScopeIsRefusedWithForbidden(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["roles"] = []string{"viewer"}

	token := provider.sign(t, claims)

	// The viewer holds users:read, but not the scope that deletes a
	// user.
	rec := request(t, server, http.MethodDelete, "/v1/users/abc", token)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected status 403, got %d (%s)", rec.Code, rec.Body.String())
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonInsufficientScope) {
		t.Fatalf("expected code %q, got %q", ReasonInsufficientScope, body.Code)
	}
}

func TestSufficientScopeIsAccepted(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	claims := validClaims()
	claims["roles"] = []string{"admin"}

	token := provider.sign(t, claims)
	rec := request(t, server, http.MethodDelete, "/v1/users/abc", token)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestMissingHeaderIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	rec := request(t, server, http.MethodGet, "/v1/users", "")

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonMissingToken) {
		t.Fatalf("expected code %q, got %q", ReasonMissingToken, body.Code)
	}
}

func TestNonBearerHeaderIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	req := httptest.NewRequest(http.MethodGet, "/v1/users", nil)
	req.Header.Set("Authorization", "Basic dXNlcjpwYXNz")

	rec := do(t, server, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonMissingToken) {
		t.Fatalf("expected code %q, got %q", ReasonMissingToken, body.Code)
	}
}

func TestInvalidTokenIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	server := testServer(t, provider, nil)

	rec := request(t, server, http.MethodGet, "/v1/users", "not-a-token")

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonInvalidToken) {
		t.Fatalf("expected code %q, got %q", ReasonInvalidToken, body.Code)
	}
}

func TestRateLimitExhaustedIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	limiter := NewRateLimiter(2)
	server := testServer(t, provider, limiter)

	token := provider.sign(t, validClaims())

	for attempt := 0; attempt < 2; attempt++ {
		rec := request(t, server, http.MethodGet, "/v1/users", token)
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d: expected status 200, got %d", attempt, rec.Code)
		}
	}

	rec := request(t, server, http.MethodGet, "/v1/users", token)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected status 429, got %d (%s)", rec.Code, rec.Body.String())
	}

	body := decodeError(t, rec)
	if body.Code != "rate_limited" {
		t.Fatalf("expected code rate_limited, got %q", body.Code)
	}
}

func TestRateLimitIsAppliedPerPrincipal(t *testing.T) {
	provider := newTestProvider(t)
	limiter := NewRateLimiter(1)
	server := testServer(t, provider, limiter)

	first := provider.sign(t, validClaims())

	claims := validClaims()
	claims["sub"] = "user-2"
	second := provider.sign(t, claims)

	if rec := request(t, server, http.MethodGet, "/v1/users", first); rec.Code != http.StatusOK {
		t.Fatalf("expected status 200 for the first principal, got %d", rec.Code)
	}
	if rec := request(t, server, http.MethodGet, "/v1/users", first); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected status 429 for the first principal, got %d", rec.Code)
	}
	if rec := request(t, server, http.MethodGet, "/v1/users", second); rec.Code != http.StatusOK {
		t.Fatalf("expected status 200 for the second principal, got %d", rec.Code)
	}
}

func TestInactiveUserIsRefused(t *testing.T) {
	provider := newTestProvider(t)
	config := testConfig(provider.jwksURI())

	middleware := NewMiddleware(NewVerifier(config), nil).
		WithInactiveUserCheck(func(Principal) bool { return true })

	mux := http.NewServeMux()
	mux.Handle("/v1/users", middleware.Handler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	token := provider.sign(t, validClaims())
	rec := request(t, mux, http.MethodGet, "/v1/users", token)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected status 401, got %d", rec.Code)
	}

	body := decodeError(t, rec)
	if body.Code != string(ReasonInactiveUser) {
		t.Fatalf("expected code %q, got %q", ReasonInactiveUser, body.Code)
	}
}

func TestOpenRouteNeedsNoScope(t *testing.T) {
	provider := newTestProvider(t)
	config := testConfig(provider.jwksURI())

	middleware := NewMiddleware(NewVerifier(config), nil)

	mux := http.NewServeMux()
	mux.Handle("/v1/auth/login", middleware.Handler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	claims := validClaims()
	claims["roles"] = []string{}

	token := provider.sign(t, claims)
	rec := request(t, mux, http.MethodPost, "/v1/auth/login", token)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestVerifierReportsTheReasonOfEveryFailure(t *testing.T) {
	provider := newTestProvider(t)
	verifier := NewVerifier(testConfig(provider.jwksURI()))

	cases := []struct {
		name   string
		claims map[string]any
		reason FailureReason
	}{
		{
			name:   "expired",
			claims: map[string]any{"exp": time.Now().Add(-time.Hour).Unix()},
			reason: ReasonExpiredToken,
		},
		{
			name:   "wrong issuer",
			claims: map[string]any{"iss": "https://another.auth.test"},
			reason: ReasonWrongIssuer,
		},
		{
			name:   "wrong audience",
			claims: map[string]any{"aud": "another-api"},
			reason: ReasonWrongAudience,
		},
		{
			name:   "not yet valid",
			claims: map[string]any{"nbf": time.Now().Add(time.Hour).Unix()},
			reason: ReasonNotYetValid,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			claims := validClaims()
			for name, value := range testCase.claims {
				claims[name] = value
			}

			_, reason, message := verifier.Verify(context.Background(), provider.sign(t, claims))
			if reason != testCase.reason {
				t.Fatalf("expected reason %q, got %q", testCase.reason, reason)
			}
			if message == "" {
				t.Fatal("expected a message explaining the refusal")
			}
		})
	}
}

package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

// bearerPrefix is the prefix of an authorization header that carries a
// bearer token.
const bearerPrefix = "bearer "

// principalContextKey is the key the principal is stored under in the
// context of a request.
type principalContextKey struct{}

// PrincipalFromContext returns the principal of a request.
//
// It reports false when the request was not authenticated, which happens
// on routes the middleware does not protect.
func PrincipalFromContext(ctx context.Context) (Principal, bool) {
	principal, ok := ctx.Value(principalContextKey{}).(Principal)
	return principal, ok
}

// ContextWithPrincipal returns a context that carries a principal.
func ContextWithPrincipal(ctx context.Context, principal Principal) context.Context {
	return context.WithValue(ctx, principalContextKey{}, principal)
}

// Middleware authenticates a request and checks its scopes.
//
// The token is verified before the handler runs, so an unauthorised
// request never reaches the business logic. The scope requirement comes
// from the shared route catalogue, so the contract is the same in every
// runtime.
type Middleware struct {
	// verifier verifies the tokens.
	verifier *Verifier
	// limiter caps how many requests a principal may make.
	limiter *RateLimiter
	// catalogue is the role catalogue the scopes come from.
	catalogue RoleCatalogue
	// inactiveUser reports whether the account behind a principal is
	// still active.
	//
	// It is optional: when it is nil, an account is assumed to be
	// active, because the identity provider owns the account state.
	inactiveUser func(Principal) bool
}

// NewMiddleware builds the authentication middleware.
func NewMiddleware(verifier *Verifier, limiter *RateLimiter) *Middleware {
	return &Middleware{
		verifier:  verifier,
		limiter:   limiter,
		catalogue: Roles,
	}
}

// WithInactiveUserCheck adds a check for the state of the account.
//
// The check is called with the principal of the request, and a refusal
// is reported as "inactive_user".
func (m *Middleware) WithInactiveUserCheck(check func(Principal) bool) *Middleware {
	m.inactiveUser = check
	return m
}

// WithCatalogue sets the role catalogue the scopes come from.
func (m *Middleware) WithCatalogue(catalogue RoleCatalogue) *Middleware {
	m.catalogue = catalogue
	return m
}

// Handler returns the middleware as an HTTP handler.
//
// The middleware refuses a request with the platform's error envelope, so
// a caller sees the same shape of failure everywhere.
func (m *Middleware) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, reason, message := m.authenticate(r)
		if reason != "" {
			writeFailure(w, reason, message)
			return
		}

		// The rate limit is applied per principal, so one client cannot
		// exhaust the service's capacity for the others.
		if m.limiter != nil {
			limit := m.limiter.Consume(principal.Subject)
			if !limit.Allowed {
				writeRateLimited(w, limit)
				return
			}
		}

		required := ScopesForRoute(r.Method, r.URL.RequestURI(), m.catalogue)
		if !principal.HasAllScopes(required) {
			writeFailure(w, ReasonInsufficientScope, insufficientMessage(required))
			return
		}

		// The principal is carried on the context of the request, which
		// the handlers read.
		next.ServeHTTP(w, r.WithContext(ContextWithPrincipal(r.Context(), principal)))
	})
}

// authenticate verifies the token of a request and builds the principal.
//
// An empty reason means the request may proceed.
func (m *Middleware) authenticate(r *http.Request) (Principal, FailureReason, string) {
	token, ok := bearerToken(r.Header.Get("Authorization"))
	if !ok {
		return Principal{}, ReasonMissingToken, "An access token is required."
	}

	principal, reason, message := m.verifier.Verify(r.Context(), token)
	if reason != "" {
		return Principal{}, reason, message
	}

	if m.inactiveUser != nil && m.inactiveUser(principal) {
		return Principal{}, ReasonInactiveUser, "The account is not active."
	}

	return principal, "", ""
}

// bearerToken reads the token of an authorization header.
//
// The header is matched case-insensitively, so "Bearer" and "bearer" are
// both accepted.
func bearerToken(header string) (string, bool) {
	if header == "" {
		return "", false
	}

	if len(header) < len(bearerPrefix) || !strings.EqualFold(header[:len(bearerPrefix)], bearerPrefix) {
		return "", false
	}

	token := strings.TrimSpace(header[len(bearerPrefix):])
	if token == "" {
		return "", false
	}
	return token, true
}

// insufficientMessage renders the message for a refused scope.
func insufficientMessage(required []string) string {
	if len(required) == 0 {
		return "The request requires no scope."
	}
	return "The request requires the scope " + strings.Join(required, ", ") + "."
}

// writeFailure refuses a request with the platform's error envelope.
func writeFailure(w http.ResponseWriter, reason FailureReason, message string) {
	status := http.StatusUnauthorized
	if reason == ReasonInsufficientScope {
		status = http.StatusForbidden
	}

	writeJSON(w, status, map[string]any{
		"code":    string(reason),
		"message": message,
	})
}

// writeRateLimited refuses a request that exhausted its budget.
func writeRateLimited(w http.ResponseWriter, limit RateLimitResult) {
	writeJSON(w, http.StatusTooManyRequests, map[string]any{
		"code":    "rate_limited",
		"message": "The request rate limit has been exceeded.",
	})
}

// writeJSON writes a JSON response.
func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

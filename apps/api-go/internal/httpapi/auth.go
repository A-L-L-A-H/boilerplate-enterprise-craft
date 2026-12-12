package httpapi

import (
	"net/http"
	"os"
	"strings"

	"github.com/craft/mono/apps/api-go/internal/auth"
	"github.com/craft/mono/apps/api-go/internal/domain"
)

// The paths that stay open.
//
// The probes and the metrics endpoint are scraped or polled without a
// principal, so they cannot require one.
var openPaths = map[string]struct{}{
	"/healthz": {},
	"/readyz":  {},
	"/metrics": {},
}

// AuthenticatedRouter returns the router with the authentication
// middleware applied.
//
// Every route except the probes requires a valid access token, and the
// scopes the route needs are checked before the handler runs.
func AuthenticatedRouter(handler *Handler, middleware *auth.Middleware) http.Handler {
	router := handler.Router()

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, open := openPaths[strings.TrimSuffix(r.URL.Path, "/")]; open {
			router.ServeHTTP(w, r)
			return
		}

		middleware.Handler(router).ServeHTTP(w, r)
	})
}

// NewAuthMiddleware builds the authentication middleware from the
// environment.
func NewAuthMiddleware() (*auth.Middleware, error) {
	config, err := auth.LoadConfig()
	if err != nil {
		return nil, err
	}

	verifier := auth.NewVerifier(config)
	limiter := auth.NewRateLimiter(config.RateLimitPerMinute)

	return auth.NewMiddleware(verifier, limiter), nil
}

// AuthConfigured reports whether the service is configured to
// authenticate the requests.
//
// A deployment without the identity provider settings runs open, which
// is only appropriate for a local development stack.
func AuthConfigured() bool {
	return os.Getenv("AUTH_JWKS_URI") != "" && os.Getenv("AUTH_ISSUER") != ""
}

// ensure the domain package stays referenced, so the compiler catches a
// removal of the type the handler returns.
var _ = domain.User{}

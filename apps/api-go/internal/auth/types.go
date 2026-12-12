// Package auth implements the authentication middleware of api-go.
//
// The rules live in the shared contract of packages/auth-core: the role
// catalogue, the scope expansion, the route matching and the rate limiter
// all behave the same way here as they do in the TypeScript, Python and
// Rust services, so a token accepted by one runtime is accepted by all of
// them.
package auth

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

// AccessTokenClaims are the claims an access token carries.
type AccessTokenClaims struct {
	// Subject is the user's identifier.
	Subject string `json:"sub"`
	// Email is the user's email address.
	Email string `json:"email,omitempty"`
	// Name is the user's display name.
	Name string `json:"name,omitempty"`
	// Roles are the roles the user holds.
	Roles []string `json:"roles,omitempty"`
	// Scopes are the scopes granted directly on the token.
	Scopes []string `json:"scopes,omitempty"`
	// Tenant is the tenant the user operates in.
	Tenant string `json:"tenant,omitempty"`
	// Issuer is the party that issued the token.
	Issuer string `json:"iss,omitempty"`
	// Audience is the audience the token is for.
	Audience []string `json:"aud,omitempty"`
	// IssuedAt is the issue time, in seconds since the epoch.
	IssuedAt int64 `json:"iat,omitempty"`
	// ExpiresAt is the expiry time, in seconds since the epoch.
	ExpiresAt int64 `json:"exp,omitempty"`
	// NotBefore is the earliest time the token is valid at, in seconds
	// since the epoch.
	NotBefore int64 `json:"nbf,omitempty"`
	// TokenID is the token's unique identifier, used for revocation.
	TokenID string `json:"jti,omitempty"`
}

// Principal is the identity a request runs as.
type Principal struct {
	// Subject is the user's identifier.
	Subject string `json:"subject"`
	// Email is the user's email address.
	Email string `json:"email,omitempty"`
	// Roles are the roles the user holds.
	Roles []string `json:"roles"`
	// Scopes are the scopes the user effectively holds, after the roles
	// have been expanded.
	Scopes []string `json:"scopes"`
	// Tenant is the tenant the user operates in.
	Tenant string `json:"tenant,omitempty"`
}

// HasScope reports whether the principal holds a scope.
//
// An empty requirement is always satisfied, so a route that demands no
// scope is open to every authenticated caller.
func (p Principal) HasScope(required string) bool {
	if required == "" {
		return true
	}
	for _, scope := range p.Scopes {
		if scope == required {
			return true
		}
	}
	return false
}

// HasAllScopes reports whether the principal holds every required scope.
func (p Principal) HasAllScopes(required []string) bool {
	for _, scope := range required {
		if !p.HasScope(scope) {
			return false
		}
	}
	return true
}

// HasRole reports whether the principal holds a role.
func (p Principal) HasRole(role string) bool {
	for _, held := range p.Roles {
		if held == role {
			return true
		}
	}
	return false
}

// FailureReason is why a token was refused.
//
// The values are stable across every runtime, so the same failure is
// reported the same way everywhere.
type FailureReason string

// The reasons a request can be refused.
const (
	// ReasonMissingToken means no bearer token was presented.
	ReasonMissingToken FailureReason = "missing_token"
	// ReasonInvalidToken means the token could not be verified.
	ReasonInvalidToken FailureReason = "invalid_token"
	// ReasonExpiredToken means the token has expired.
	ReasonExpiredToken FailureReason = "expired_token"
	// ReasonNotYetValid means the token is not valid yet.
	ReasonNotYetValid FailureReason = "not_yet_valid"
	// ReasonWrongIssuer means the token was issued by another party.
	ReasonWrongIssuer FailureReason = "wrong_issuer"
	// ReasonWrongAudience means the token is for another audience.
	ReasonWrongAudience FailureReason = "wrong_audience"
	// ReasonInsufficientScope means the token lacks a scope the route
	// requires.
	ReasonInsufficientScope FailureReason = "insufficient_scope"
	// ReasonInactiveUser means the account behind the token is not
	// active.
	ReasonInactiveUser FailureReason = "inactive_user"
)

// Config is the configuration that decides how a token is verified.
type Config struct {
	// Issuer is the expected issuer.
	Issuer string
	// Audience is the expected audience.
	Audience string
	// JWKSURI is the URL of the JWKS endpoint.
	JWKSURI string
	// AccessTokenTTLSeconds is how long an access token lives.
	AccessTokenTTLSeconds int
	// RefreshTokenTTLSeconds is how long a refresh token lives.
	RefreshTokenTTLSeconds int
	// RateLimitPerMinute is how many requests a principal may make per
	// minute.
	RateLimitPerMinute int
	// ClockSkewSeconds is the clock skew tolerated when checking the
	// expiry, in seconds.
	ClockSkewSeconds int
}

// DefaultConfig is the configuration used when nothing else is set.
//
// The values mirror DEFAULT_AUTH_CONFIG of packages/auth-core.
var DefaultConfig = Config{
	Issuer:                 "https://auth.craft.local",
	Audience:               "craft-api",
	JWKSURI:                "http://localhost:8085/.well-known/jwks.json",
	AccessTokenTTLSeconds:  900,
	RefreshTokenTTLSeconds: 60 * 60 * 24 * 30,
	RateLimitPerMinute:     120,
	ClockSkewSeconds:       30,
}

// LoadConfig reads the authentication configuration from the environment.
//
// The configuration is validated once, so a misconfigured deployment fails
// at boot rather than at the first request.
func LoadConfig() (Config, error) {
	return LoadConfigFrom(os.LookupEnv)
}

// LoadConfigFrom reads the authentication configuration from a lookup
// function.
//
// The lookup is injectable so the tests do not depend on the environment of
// the machine they run on.
func LoadConfigFrom(lookup func(string) (string, bool)) (Config, error) {
	cfg := DefaultConfig

	text := func(key string, fallback string) (string, error) {
		raw, ok := lookup(key)
		if !ok || raw == "" {
			return fallback, nil
		}
		return raw, nil
	}

	var err error
	if cfg.Issuer, err = text("AUTH_ISSUER", cfg.Issuer); err != nil {
		return Config{}, err
	}
	if cfg.Audience, err = text("AUTH_AUDIENCE", cfg.Audience); err != nil {
		return Config{}, err
	}
	if cfg.JWKSURI, err = text("AUTH_JWKS_URI", cfg.JWKSURI); err != nil {
		return Config{}, err
	}

	number := func(key string, fallback int) (int, error) {
		raw, ok := lookup(key)
		if !ok || raw == "" {
			return fallback, nil
		}
		parsed, convErr := strconv.Atoi(strings.TrimSpace(raw))
		if convErr != nil {
			return 0, fmt.Errorf("%s must be an integer, got %q", key, raw)
		}
		return parsed, nil
	}

	if cfg.AccessTokenTTLSeconds, err = number("AUTH_ACCESS_TOKEN_TTL_SECONDS", cfg.AccessTokenTTLSeconds); err != nil {
		return Config{}, err
	}
	if cfg.RefreshTokenTTLSeconds, err = number("AUTH_REFRESH_TOKEN_TTL_SECONDS", cfg.RefreshTokenTTLSeconds); err != nil {
		return Config{}, err
	}
	if cfg.RateLimitPerMinute, err = number("AUTH_RATE_LIMIT_PER_MINUTE", cfg.RateLimitPerMinute); err != nil {
		return Config{}, err
	}
	if cfg.ClockSkewSeconds, err = number("AUTH_CLOCK_SKEW_SECONDS", cfg.ClockSkewSeconds); err != nil {
		return Config{}, err
	}

	return cfg, nil
}

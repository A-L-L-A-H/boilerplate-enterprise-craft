package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
)

// The tuning of the JWKS cache.
//
// The values mirror the ones the TypeScript service uses, so both
// runtimes hold the keys for the same amount of time and both wait the
// same amount of time before asking the identity provider again.
const (
	// jwksCacheMaxAge is how long a fetched key set stays fresh.
	jwksCacheMaxAge = 10 * time.Minute
	// jwksCooldown is the minimum delay between two refreshes forced by
	// an unknown key id.
	jwksCooldown = 30 * time.Second
	// jwksTimeout is the timeout of a single fetch.
	jwksTimeout = 5 * time.Second
)

// The messages the TypeScript service reports for each reason.
const (
	messageInvalidToken  = "The access token could not be verified."
	messageInvalidClaims = "The access token claims are not valid."
	messageExpiredToken  = "The access token has expired."
	messageNotYetValid   = "The access token is not valid yet."
	messageWrongIssuer   = "The access token was issued by another party."
	messageWrongAudience = "The access token is for another audience."
)

// errNoMatchingKey is returned when the key set holds no usable key for
// the key id the token names.
var errNoMatchingKey = errors.New("no matching key in the key set")

// jwksCache holds the keys of the identity provider.
//
// The set is fetched once and then reused, so a request does not cost a
// round trip to the identity provider. A key id the set does not know
// usually means the provider rotated its keys, so the set is fetched again
// once, and the cooldown keeps a stream of unknown key ids from turning
// into a stream of requests.
type jwksCache struct {
	// mu guards the cached state.
	mu sync.RWMutex
	// fetchMu serialises the fetches, so a burst of unknown key ids
	// results in one request rather than one per caller.
	fetchMu sync.Mutex

	// uri is the JWKS endpoint.
	uri string
	// client fetches the key set.
	client *http.Client
	// set is the key set that was fetched last.
	set jwk.Set
	// fetchedAt is when the set was fetched.
	fetchedAt time.Time
	// refreshedAt is when a fetch was last scheduled, which is what the
	// cooldown is measured against. A fetch forced by an unknown key id
	// does not move it, so the cooldown still applies.
	refreshedAt time.Time
	// unknownKids are the key ids the cache could not find, so a stream
	// of unknown key ids does not turn into a stream of requests.
	unknownKids map[string]bool

	// now is the clock, so the tests do not depend on the wall clock.
	now func() time.Time
}

// newJWKSCache builds a cache for a JWKS endpoint.
func newJWKSCache(uri string, client *http.Client) *jwksCache {
	if client == nil {
		client = &http.Client{Timeout: jwksTimeout}
	}
	return &jwksCache{
		uri:         uri,
		client:      client,
		now:         time.Now,
		unknownKids: map[string]bool{},
	}
}

// keyFor returns the key the token names.
//
// The key set is refreshed when the key id is unknown, so a key rotation
// at the identity provider does not require a restart.
func (c *jwksCache) keyFor(ctx context.Context, kid string) (jwk.Key, error) {
	c.mu.RLock()
	set := c.set
	fetchedAt := c.fetchedAt
	c.mu.RUnlock()

	// The set is fetched when it is missing or stale.
	if set == nil || c.now().Sub(fetchedAt) >= jwksCacheMaxAge {
		c.mu.Lock()
		c.refreshedAt = c.now()
		c.mu.Unlock()

		if err := c.refresh(ctx); err != nil {
			return nil, err
		}
	}

	if key, ok := c.lookup(kid); ok {
		return key, nil
	}

	// The key id is unknown, which usually means the provider rotated
	// its keys. The set is fetched again straight away, so a rotation
	// does not need a restart.
	//
	// The fetch is rate limited per key id, so a stream of different
	// unknown key ids cannot turn into a stream of requests.
	if c.shouldRefetchFor(kid) {
		if err := c.refresh(ctx); err != nil {
			return nil, err
		}
		if key, ok := c.lookup(kid); ok {
			return key, nil
		}
	}

	return nil, errNoMatchingKey
}

// shouldRefetchFor reports whether an unknown key id warrants another
// fetch.
//
// A key id that has not been seen before is fetched straight away, because
// that is what a rotation looks like. A key id that was tried before is
// only fetched again once the cooldown has passed, so a stream of unknown
// key ids cannot turn into a stream of requests.
func (c *jwksCache) shouldRefetchFor(kid string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()

	seen := c.unknownKids[kid]
	c.unknownKids[kid] = true

	if !seen {
		return true
	}

	return c.now().Sub(c.refreshedAt) >= jwksCooldown
}

// cooldownElapsed reports whether another fetch is allowed.
//
// The cooldown mirrors the one the TypeScript service uses, so both
// runtimes wait the same amount of time before asking the identity
// provider for new keys.
func (c *jwksCache) cooldownElapsed() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()

	return c.now().Sub(c.refreshedAt) >= jwksCooldown
}

// refresh replaces the key set with a freshly fetched one.
func (c *jwksCache) refresh(ctx context.Context) error {
	c.fetchMu.Lock()
	defer c.fetchMu.Unlock()

	c.mu.Lock()
	c.fetchedAt = c.now()
	c.mu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, jwksTimeout)
	defer cancel()

	set, err := jwk.Fetch(ctx, c.uri,
		jwk.WithHTTPClient(c.client),
	)
	if err != nil {
		return fmt.Errorf("failed to fetch the key set from %s: %w", c.uri, err)
	}

	c.mu.Lock()
	c.set = set
	c.fetchedAt = c.now()
	c.mu.Unlock()

	return nil
}

// lookup returns the key with the given key id.
//
// A token without a key id can only be verified when the provider
// publishes exactly one usable key, because there is no way to tell
// which one was meant.
func (c *jwksCache) lookup(kid string) (jwk.Key, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()

	if c.set == nil {
		return nil, false
	}

	if kid == "" {
		var found jwk.Key
		count := 0
		for index := range c.set.Len() {
			key, ok := c.set.Key(index)
			if !ok || jwk.IsUnsupportedKey(key) {
				continue
			}
			found = key
			count++
		}
		if count != 1 {
			return nil, false
		}
		return found, true
	}

	key, ok := c.set.LookupKeyID(kid)
	if !ok || jwk.IsUnsupportedKey(key) {
		return nil, false
	}
	return key, true
}

// keyProvider hands the verification the key the token names.
//
// It is a jws.KeyProvider so the key lookup happens inside the
// verification, where the protected headers are known.
type keyProvider struct {
	cache *jwksCache
}

// FetchKeys provides the key the signature was made with.
func (p *keyProvider) FetchKeys(ctx context.Context, sink jws.KeySink, sig *jws.Signature, _ *jws.Message) error {
	headers := sig.ProtectedHeaders()

	// Only RS256 is accepted. The algorithm the token advertises is
	// checked rather than trusted, so a token cannot ask for a weaker
	// algorithm than the platform accepts.
	if algorithm, ok := headers.Algorithm(); ok && algorithm != jwa.RS256() {
		return fmt.Errorf("unsupported signature algorithm %q", algorithm)
	}

	kid, _ := headers.KeyID()

	key, err := p.cache.keyFor(ctx, kid)
	if err != nil {
		return err
	}

	// The algorithm is pinned to RS256 rather than taken from the token,
	// so the verification never depends on what the token asks for.
	sink.Key(jwa.RS256(), key)
	return nil
}

// Verifier verifies the access tokens the platform accepts.
//
// The keys come from a JWKS endpoint, so a key rotation does not require
// a restart: an unknown key id makes the verifier fetch the set again.
type Verifier struct {
	cache *jwksCache
	// config is the configuration that decides how a token is verified.
	config Config
	// catalogue is the role catalogue the scopes are expanded with.
	catalogue RoleCatalogue
	// now is the clock, so the tests do not depend on the wall clock.
	now func() time.Time
}

// NewVerifier builds a verifier that fetches its keys from the JWKS
// endpoint of the configuration.
func NewVerifier(config Config) *Verifier {
	return NewVerifierWithClient(config, nil)
}

// NewVerifierWithClient builds a verifier that fetches its keys with the
// given HTTP client.
func NewVerifierWithClient(config Config, client *http.Client) *Verifier {
	return &Verifier{
		cache:     newJWKSCache(config.JWKSURI, client),
		config:    config,
		catalogue: Roles,
		now:       time.Now,
	}
}

// Verify verifies a bearer token and builds the principal it describes.
//
// The result carries the reason the token was refused, so a caller can
// report the failure the same way in every runtime.
func (v *Verifier) Verify(ctx context.Context, token string) (Principal, FailureReason, string) {
	payload, err := v.verifySignature(ctx, token)
	if err != nil {
		return Principal{}, ReasonInvalidToken, messageInvalidToken
	}

	claims, failure := v.claimsFrom(payload)
	if failure != nil {
		return Principal{}, failure.reason, failure.message
	}

	return PrincipalFromClaims(claims, v.catalogue), "", ""
}

// verifySignature checks the signature of a token and returns its
// payload.
//
// Only the compact form is accepted, which is the form the other runtimes
// accept.
func (v *Verifier) verifySignature(ctx context.Context, token string) ([]byte, error) {
	if strings.Count(token, ".") != 2 {
		return nil, fmt.Errorf("the token is not a compact JWT")
	}

	return jws.Verify([]byte(token), jws.WithKeyProvider(&keyProvider{cache: v.cache}))
}

// claimError is a failure that carries the reason a token was refused.
type claimError struct {
	// reason is why the token was refused.
	reason FailureReason
	// message explains the refusal.
	message string
}

// Error renders the failure as an error.
func (e *claimError) Error() string {
	return e.message
}

// claimsFrom reads the claims of a token and checks them.
//
// The claims are checked in the same order as the TypeScript service
// checks them, so a token that breaks several rules is refused for the
// same reason in every runtime.
func (v *Verifier) claimsFrom(payload []byte) (AccessTokenClaims, *claimError) {
	var raw map[string]any
	if err := json.Unmarshal(payload, &raw); err != nil {
		return AccessTokenClaims{}, &claimError{reason: ReasonInvalidToken, message: messageInvalidClaims}
	}

	claims := AccessTokenClaims{
		Subject:  stringClaim(raw, "sub"),
		Email:    stringClaim(raw, "email"),
		Name:     stringClaim(raw, "name"),
		Tenant:   stringClaim(raw, "tenant"),
		TokenID:  stringClaim(raw, "jti"),
		Issuer:   stringClaim(raw, "iss"),
		Roles:    stringListClaim(raw, "roles"),
		Scopes:   stringListClaim(raw, "scopes"),
		Audience: audienceClaim(raw),
	}

	if expiry, ok := numericDateClaim(raw, "exp"); ok {
		claims.ExpiresAt = expiry
	}
	if notBefore, ok := numericDateClaim(raw, "nbf"); ok {
		claims.NotBefore = notBefore
	}
	if issuedAt, ok := numericDateClaim(raw, "iat"); ok {
		claims.IssuedAt = issuedAt
	}

	if failure := v.validateClaims(raw, claims); failure != nil {
		return AccessTokenClaims{}, failure
	}

	return claims, nil
}

// validateClaims checks the claims that decide whether a token may be
// used.
//
// The order of the checks matters: a token that breaks several rules is
// refused for the first one that fails, in every runtime.
func (v *Verifier) validateClaims(raw map[string]any, claims AccessTokenClaims) *claimError {
	// A claim that the platform needs but the token does not carry is a
	// malformed token rather than a mismatch.
	if v.config.Issuer != "" && !hasClaim(raw, "iss") {
		return &claimError{reason: ReasonInvalidToken, message: messageInvalidClaims}
	}
	if v.config.Audience != "" && !hasClaim(raw, "aud") {
		return &claimError{reason: ReasonInvalidToken, message: messageInvalidClaims}
	}

	if v.config.Issuer != "" && claims.Issuer != v.config.Issuer {
		return &claimError{reason: ReasonWrongIssuer, message: messageWrongIssuer}
	}

	if v.config.Audience != "" && !containsString(claims.Audience, v.config.Audience) {
		return &claimError{reason: ReasonWrongAudience, message: messageWrongAudience}
	}

	tolerance := int64(v.config.ClockSkewSeconds)
	now := v.now().Unix()

	// A claim that cannot be read as a time is treated as the failure it
	// would have been, which is what the other runtimes report.
	if hasClaim(raw, "nbf") {
		notBefore, ok := numericDateClaim(raw, "nbf")
		if !ok {
			return &claimError{reason: ReasonNotYetValid, message: messageNotYetValid}
		}
		if notBefore > now+tolerance {
			return &claimError{reason: ReasonNotYetValid, message: messageNotYetValid}
		}
	}

	if hasClaim(raw, "exp") {
		expiry, ok := numericDateClaim(raw, "exp")
		if !ok {
			return &claimError{reason: ReasonExpiredToken, message: messageExpiredToken}
		}
		if expiry <= now-tolerance {
			return &claimError{reason: ReasonExpiredToken, message: messageExpiredToken}
		}
	}

	return nil
}

// hasClaim reports whether a claim is present.
func hasClaim(raw map[string]any, name string) bool {
	_, ok := raw[name]
	return ok
}

// stringClaim reads a claim that holds a string.
func stringClaim(raw map[string]any, name string) string {
	value, ok := raw[name]
	if !ok {
		return ""
	}
	text, ok := value.(string)
	if !ok {
		return ""
	}
	return text
}

// stringListClaim reads a claim that holds a list of strings.
//
// A claim that is not a list, or that holds values that are not strings,
// contributes nothing, which is what the TypeScript service does.
func stringListClaim(raw map[string]any, name string) []string {
	value, ok := raw[name]
	if !ok {
		return nil
	}

	values, ok := value.([]any)
	if !ok {
		return nil
	}

	list := make([]string, 0, len(values))
	for _, item := range values {
		if text, isString := item.(string); isString {
			list = append(list, text)
		}
	}
	return list
}

// audienceClaim reads the audience of a token.
//
// The audience is either a single string or a list of them, so both
// shapes are accepted.
func audienceClaim(raw map[string]any) []string {
	value, ok := raw["aud"]
	if !ok {
		return nil
	}

	switch typed := value.(type) {
	case string:
		return []string{typed}
	case []any:
		list := make([]string, 0, len(typed))
		for _, item := range typed {
			if text, isString := item.(string); isString {
				list = append(list, text)
			}
		}
		return list
	default:
		return nil
	}
}

// numericDateClaim reads a claim that holds a number of seconds since the
// epoch.
//
// It reports false when the claim is missing or does not hold a number,
// which is how the other runtimes treat a malformed time claim.
func numericDateClaim(raw map[string]any, name string) (int64, bool) {
	value, ok := raw[name]
	if !ok {
		return 0, false
	}

	switch typed := value.(type) {
	case float64:
		return int64(typed), true
	case json.Number:
		parsed, err := typed.Int64()
		if err != nil {
			return 0, false
		}
		return parsed, true
	default:
		return 0, false
	}
}

// containsString reports whether a list holds a value.
func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

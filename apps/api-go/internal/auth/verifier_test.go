package auth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
	"github.com/lestrrat-go/jwx/v3/jwt"
)

// rotatingProvider publishes one key and can rotate to another one.
type rotatingProvider struct {
	// current is the key that is published.
	current jwk.Key
	// kid is the key id of the published key.
	kid string
	// privateKey signs the tokens.
	privateKey *rsa.PrivateKey
	// requests counts the fetches of the JWKS.
	requests int
}

// newRotatingProvider builds a provider that publishes a single key.
func newRotatingProvider(t *testing.T) (*rotatingProvider, *httptest.Server) {
	t.Helper()

	provider, _ := newSigningKey(t, testKeyID)

	mux := http.NewServeMux()
	mux.HandleFunc(testJWKSPath, func(w http.ResponseWriter, _ *http.Request) {
		provider.requests++

		set := jwk.NewSet()
		if err := set.AddKey(provider.current); err != nil {
			t.Errorf("add key: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(set)
	})

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)

	return provider, server
}

// newSigningKey builds a key pair and its published public key.
//
// The key id is given, so a rotation can publish a key under a new one.
func newSigningKey(t *testing.T, kid string) (*rotatingProvider, jwk.Key) {
	t.Helper()

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	raw, err := jwk.Import(privateKey)
	if err != nil {
		t.Fatalf("import key: %v", err)
	}
	if err := raw.Set(jwk.KeyIDKey, kid); err != nil {
		t.Fatalf("set key id: %v", err)
	}
	if err := raw.Set(jwk.AlgorithmKey, jwa.RS256().String()); err != nil {
		t.Fatalf("set algorithm: %v", err)
	}
	if err := raw.Set(jwk.KeyUsageKey, jwk.ForSignature.String()); err != nil {
		t.Fatalf("set key usage: %v", err)
	}

	publicKey, err := raw.PublicKey()
	if err != nil {
		t.Fatalf("public key: %v", err)
	}

	return &rotatingProvider{privateKey: privateKey, current: publicKey, kid: kid}, publicKey
}

// sign mints a token with the given claims.
func (p *rotatingProvider) sign(t *testing.T, claims map[string]any) string {
	t.Helper()

	builder := jwt.NewBuilder()
	for name, value := range claims {
		builder = builder.Claim(name, value)
	}

	token, err := builder.Build()
	if err != nil {
		t.Fatalf("build token: %v", err)
	}

	headers := jws.NewHeaders()
	if err := headers.Set(jws.KeyIDKey, p.kid); err != nil {
		t.Fatalf("set key id header: %v", err)
	}

	signed, err := jwt.Sign(token, jwt.WithKey(jwa.RS256(), p.privateKey, jws.WithProtectedHeaders(headers)))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	return string(signed)
}

func TestTheJWKSIsFetchedOnceAndThenCached(t *testing.T) {
	provider, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	for attempt := 0; attempt < 3; attempt++ {
		_, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims()))
		if reason != "" {
			t.Fatalf("attempt %d was refused: %s", attempt, reason)
		}
	}

	if provider.requests != 1 {
		t.Fatalf("expected the key set to be fetched once, got %d fetches", provider.requests)
	}
}

func TestAnUnknownKeyIdMakesTheVerifierFetchTheSetAgain(t *testing.T) {
	provider, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	// The first fetch fills the cache.
	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted, got %s", reason)
	}
	if provider.requests != 1 {
		t.Fatalf("expected 1 fetch, got %d", provider.requests)
	}

	// The provider rotates its keys, so the new token names a key id the
	// cached set does not hold.
	rotated, _ := newSigningKey(t, "craft-rotated-key")
	provider.current = rotated.current
	provider.kid = rotated.kid
	provider.privateKey = rotated.privateKey

	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted after the rotation, got %s", reason)
	}
	if provider.requests != 2 {
		t.Fatalf("expected the key set to be fetched again, got %d fetches", provider.requests)
	}
}

func TestTheCooldownStopsAStreamOfUnknownKeyIds(t *testing.T) {
	provider, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	// The first fetch fills the cache.
	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted, got %s", reason)
	}

	// The provider rotates its keys, so the new token names a key id the
	// cached set does not hold.
	rotated, _ := newSigningKey(t, "craft-rotated-key")
	provider.current = rotated.current
	provider.kid = rotated.kid
	provider.privateKey = rotated.privateKey

	// The first unknown key id makes the verifier fetch the set again,
	// which finds the new key.
	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted after the rotation, got %s", reason)
	}
	if provider.requests != 2 {
		t.Fatalf("expected 2 fetches, got %d", provider.requests)
	}

	// A token that names a key id nobody publishes does not make the
	// verifier fetch the set again straight away, because the cooldown
	// is still running.
	headers := jws.NewHeaders()
	if err := headers.Set(jws.KeyIDKey, "a-key-nobody-publishes"); err != nil {
		t.Fatalf("set key id header: %v", err)
	}
	builder := jwt.NewBuilder()
	for name, value := range validClaims() {
		builder = builder.Claim(name, value)
	}
	token, err := builder.Build()
	if err != nil {
		t.Fatalf("build token: %v", err)
	}
	signed, err := jwt.Sign(token, jwt.WithKey(jwa.RS256(), provider.privateKey, jws.WithProtectedHeaders(headers)))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	if _, reason, _ := verifier.Verify(context.Background(), string(signed)); reason != ReasonInvalidToken {
		t.Fatalf("expected the reason %q, got %q", ReasonInvalidToken, reason)
	}

	// The key id was fetched for the first time, so the set was fetched
	// again to look for it.
	if provider.requests != 3 {
		t.Fatalf("expected 3 fetches, got %d", provider.requests)
	}

	// The same key id is tried again, and the cooldown stops another
	// fetch.
	if _, reason, _ := verifier.Verify(context.Background(), string(signed)); reason != ReasonInvalidToken {
		t.Fatalf("expected the reason %q, got %q", ReasonInvalidToken, reason)
	}
	if provider.requests != 3 {
		t.Fatalf("expected the cooldown to stop another fetch, got %d fetches", provider.requests)
	}
}

func TestATokenSignedByAnotherKeyIsRefused(t *testing.T) {
	_, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	other, _ := newSigningKey(t, testKeyID)
	otherProvider := &rotatingProvider{privateKey: other.privateKey, current: other.current, kid: other.kid}

	_, reason, _ := verifier.Verify(context.Background(), otherProvider.sign(t, validClaims()))
	if reason != ReasonInvalidToken {
		t.Fatalf("expected the reason %q, got %q", ReasonInvalidToken, reason)
	}
}

func TestTheKeySetIsFetchedAgainWhenTheCacheIsStale(t *testing.T) {
	provider, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted, got %s", reason)
	}

	// The cache goes stale, so the next request fetches the set again.
	verifier.cache.mu.Lock()
	verifier.cache.fetchedAt = time.Now().Add(-jwksCacheMaxAge - time.Minute)
	verifier.cache.mu.Unlock()

	if _, reason, _ := verifier.Verify(context.Background(), provider.sign(t, validClaims())); reason != "" {
		t.Fatalf("expected the token to be accepted, got %s", reason)
	}
	if provider.requests != 2 {
		t.Fatalf("expected 2 fetches, got %d", provider.requests)
	}
}

func TestAnUnknownKeyIdIsRefusedWhenTheSetCannotBeRefreshed(t *testing.T) {
	_, server := newRotatingProvider(t)

	verifier := NewVerifier(testConfig(server.URL + testJWKSPath))

	// The token names a key id the provider does not publish.
	other, _ := newSigningKey(t, testKeyID)

	headers := jws.NewHeaders()
	if err := headers.Set(jws.KeyIDKey, "a-different-key"); err != nil {
		t.Fatalf("set key id header: %v", err)
	}

	builder := jwt.NewBuilder()
	for name, value := range validClaims() {
		builder = builder.Claim(name, value)
	}
	token, err := builder.Build()
	if err != nil {
		t.Fatalf("build token: %v", err)
	}
	signed, err := jwt.Sign(token, jwt.WithKey(jwa.RS256(), other.privateKey, jws.WithProtectedHeaders(headers)))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	_, reason, _ := verifier.Verify(context.Background(), string(signed))
	if reason != ReasonInvalidToken {
		t.Fatalf("expected the reason %q, got %q", ReasonInvalidToken, reason)
	}
}

package auth

import (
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

// The test identity provider signs with a single RSA key.
const (
	testKeyID     = "craft-test-key"
	testIssuer    = "https://auth.craft.test"
	testAudience  = "craft-api"
	testJWKSPath  = "/.well-known/jwks.json"
	testNowOffset = 0
)

// testProvider is a development identity provider that publishes a JWKS
// and signs the tokens the tests use.
type testProvider struct {
	// privateKey signs the tokens.
	privateKey *rsa.PrivateKey
	// publicKey is published in the JWKS.
	publicKey jwk.Key
	// server serves the JWKS.
	server *httptest.Server
	// requests counts the fetches of the JWKS.
	requests int
}

// newTestProvider builds a provider with a fresh key pair.
func newTestProvider(t *testing.T) *testProvider {
	t.Helper()

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	raw, err := jwk.Import(privateKey)
	if err != nil {
		t.Fatalf("import key: %v", err)
	}
	if err := raw.Set(jwk.KeyIDKey, testKeyID); err != nil {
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

	provider := &testProvider{privateKey: privateKey, publicKey: publicKey}

	mux := http.NewServeMux()
	mux.HandleFunc(testJWKSPath, func(w http.ResponseWriter, _ *http.Request) {
		provider.requests++

		set := jwk.NewSet()
		if err := set.AddKey(publicKey); err != nil {
			t.Errorf("add key: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(set)
	})

	provider.server = httptest.NewServer(mux)
	t.Cleanup(provider.server.Close)

	return provider
}

// jwksURI is the URL of the JWKS endpoint.
func (p *testProvider) jwksURI() string {
	return p.server.URL + testJWKSPath
}

// sign mints a token with the given claims.
//
// The claims that are not set are left out of the token, so a test can
// mint a token that is missing one of them.
func (p *testProvider) sign(t *testing.T, claims map[string]any) string {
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
	if err := headers.Set(jws.KeyIDKey, testKeyID); err != nil {
		t.Fatalf("set key id header: %v", err)
	}

	signed, err := jwt.Sign(token, jwt.WithKey(jwa.RS256(), p.privateKey, jws.WithProtectedHeaders(headers)))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	return string(signed)
}

// validClaims are the claims of a token that every check passes.
func validClaims() map[string]any {
	return map[string]any{
		"sub":   "user-1",
		"iss":   testIssuer,
		"aud":   testAudience,
		"iat":   time.Now().Add(-time.Minute).Unix(),
		"exp":   time.Now().Add(time.Hour).Unix(),
		"email": "ada@example.com",
		"roles": []string{"viewer"},
	}
}

// testConfig is the configuration the tests verify against.
func testConfig(uri string) Config {
	return Config{
		Issuer:                 testIssuer,
		Audience:               testAudience,
		JWKSURI:                uri,
		AccessTokenTTLSeconds:  900,
		RefreshTokenTTLSeconds: 3600,
		RateLimitPerMinute:     120,
		ClockSkewSeconds:       30,
	}
}

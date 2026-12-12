package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/craft/mono/apps/api-go/internal/domain"
	"github.com/craft/mono/apps/api-go/internal/store"
)

func newTestHandler() *Handler {
	return NewHandler(store.NewMemoryUsers(), newDiscardLogger(), "api-go", "test")
}

// newDiscardLogger builds a logger that discards output during tests.
func newDiscardLogger() *slog.Logger {
	return slog.New(slog.NewJSONHandler(io.Discard, &slog.HandlerOptions{Level: slog.LevelError}))
}

func TestLivenessReturnsServing(t *testing.T) {
	h := newTestHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)

	h.Router().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}

	var health domain.Health
	if err := json.NewDecoder(rec.Body).Decode(&health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health.Status != "SERVING" {
		t.Errorf("expected status SERVING, got %q", health.Status)
	}
	if health.Service != "api-go" {
		t.Errorf("expected service api-go, got %q", health.Service)
	}
}

func TestReadinessReturnsServing(t *testing.T) {
	h := newTestHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/readyz", nil)

	h.Router().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}
}

func TestCreateUserReturnsCreatedUser(t *testing.T) {
	h := newTestHandler()
	body := strings.NewReader(`{"email":"ada@example.com","displayName":"Ada"}`)
	req := httptest.NewRequest(http.MethodPost, "/v1/users", body)
	rec := httptest.NewRecorder()

	h.Router().ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected status 201, got %d body=%s", rec.Code, rec.Body.String())
	}

	var user domain.User
	if err := json.NewDecoder(rec.Body).Decode(&user); err != nil {
		t.Fatalf("decode user: %v", err)
	}
	if user.Email != "ada@example.com" {
		t.Errorf("expected email ada@example.com, got %q", user.Email)
	}
	if user.ID == "" {
		t.Error("expected a non-empty user id")
	}
	if user.Status != "active" {
		t.Errorf("expected status active, got %q", user.Status)
	}
}

func TestCreateUserRejectsDuplicateEmail(t *testing.T) {
	h := newTestHandler()
	router := h.Router()

	for range 2 {
		body := strings.NewReader(`{"email":"dup@example.com","displayName":"Dup"}`)
		req := httptest.NewRequest(http.MethodPost, "/v1/users", body)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code == http.StatusCreated {
			continue
		}
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected status 409, got %d", rec.Code)
		}
		return
	}
	t.Fatal("expected the second create to conflict")
}

func TestCreateUserRejectsMissingFields(t *testing.T) {
	h := newTestHandler()
	req := httptest.NewRequest(http.MethodPost, "/v1/users", strings.NewReader(`{"email":"only@email.com"}`))
	rec := httptest.NewRecorder()

	h.Router().ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected status 400, got %d", rec.Code)
	}
}

func TestGetUserReturnsNotFound(t *testing.T) {
	h := newTestHandler()
	req := httptest.NewRequest(http.MethodGet, "/v1/users/missing", nil)
	rec := httptest.NewRecorder()

	h.Router().ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected status 404, got %d", rec.Code)
	}
}

func TestDeleteUserRemovesUser(t *testing.T) {
	h := newTestHandler()
	router := h.Router()

	body := strings.NewReader(`{"email":"del@example.com","displayName":"Del"}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/users", body))

	var user domain.User
	if err := json.NewDecoder(rec.Body).Decode(&user); err != nil {
		t.Fatalf("decode user: %v", err)
	}

	delRec := httptest.NewRecorder()
	router.ServeHTTP(delRec, httptest.NewRequest(http.MethodDelete, "/v1/users/"+user.ID, nil))
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("expected status 204, got %d", delRec.Code)
	}

	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/v1/users/"+user.ID, nil))
	if getRec.Code != http.StatusNotFound {
		t.Fatalf("expected status 404 after delete, got %d", getRec.Code)
	}
}

func TestListUsersReturnsEnvelope(t *testing.T) {
	h := newTestHandler()
	rec := httptest.NewRecorder()

	h.Router().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/users", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}

	var payload struct {
		Users      []domain.User `json:"users"`
		Pagination struct {
			TotalSize int `json:"totalSize"`
		} `json:"pagination"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if payload.Users == nil {
		t.Error("expected users array to be present")
	}
}

func TestRequestIDHeaderIsSet(t *testing.T) {
	h := newTestHandler()
	rec := httptest.NewRecorder()

	h.Router().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Header().Get("X-Request-Id") == "" {
		t.Error("expected X-Request-Id header to be set")
	}
}

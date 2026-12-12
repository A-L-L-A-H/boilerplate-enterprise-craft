// Package domain holds the core types shared by the transport and storage
// layers. Keeping them in a leaf package avoids an import cycle between
// the HTTP handlers and the repositories.
package domain

import "errors"

// Sentinel errors returned by repositories.
var (
	// ErrNotFound is returned when an entity does not exist.
	ErrNotFound = errors.New("not found")
	// ErrConflict is returned when a uniqueness constraint is violated.
	ErrConflict = errors.New("conflict")
)

// Health describes the service's health state.
type Health struct {
	Status  string            `json:"status"`
	Service string            `json:"service"`
	Version string            `json:"version"`
	Checks  map[string]string `json:"checks,omitempty"`
}

// User is the public representation of a user.
type User struct {
	ID          string `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
	Status      string `json:"status"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

// CreateUserRequest is the payload accepted by POST /v1/users.
type CreateUserRequest struct {
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
}

// ErrorResponse is the canonical error envelope.
type ErrorResponse struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"requestId"`
}

// Repository abstracts user persistence so the HTTP layer stays testable.
type Repository interface {
	Create(email, displayName string) (User, error)
	Get(id string) (User, error)
	List(limit int) ([]User, error)
	Delete(id string) error
}

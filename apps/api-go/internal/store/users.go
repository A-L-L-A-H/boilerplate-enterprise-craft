// Package store holds the repositories that read and write data.
//
// Every query is built by the ORM, so values are always parameterised and
// SQL injection is structurally impossible.
package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/craft/mono/apps/api-go/ent"
	"github.com/craft/mono/apps/api-go/ent/users"
)

// ErrNotFound is returned when an entity does not exist.
var ErrNotFound = errors.New("not found")

// ErrConflict is returned when a uniqueness constraint is violated.
var ErrConflict = errors.New("conflict")

// User is the public representation of a user.
type User struct {
	ID          string         `json:"id"`
	Email       string         `json:"email"`
	DisplayName string         `json:"displayName"`
	Status      string         `json:"status"`
	Roles       map[string]any `json:"roles"`
	Metadata    map[string]any `json:"metadata,omitempty"`
	CreatedAt   time.Time      `json:"createdAt"`
	UpdatedAt   time.Time      `json:"updatedAt"`
}

// CreateUserInput is the input for creating a user.
type CreateUserInput struct {
	Email       string
	DisplayName string
	// PasswordHash is the Argon2 hash of the user's password.
	PasswordHash string
	Status       string
	Roles        map[string]any
	Metadata     map[string]any
}

// UsersRepository reads and writes users.
type UsersRepository struct {
	client *ent.Client
}

// NewUsersRepository builds a repository over the given client.
func NewUsersRepository(client *ent.Client) *UsersRepository {
	return &UsersRepository{client: client}
}

// Create inserts a user.
func (r *UsersRepository) Create(ctx context.Context, input CreateUserInput) (User, error) {
	status := input.Status
	if status == "" {
		status = "active"
	}

	roles := input.Roles
	if roles == nil {
		roles = map[string]any{}
	}

	created, err := r.client.Users.Create().
		SetEmail(input.Email).
		SetDisplayName(input.DisplayName).
		SetPasswordHash(input.PasswordHash).
		SetStatus(status).
		SetRoles(roles).
		SetMetadata(input.Metadata).
		Save(ctx)
	if err != nil {
		if ent.IsConstraintError(err) {
			return User{}, ErrConflict
		}
		return User{}, fmt.Errorf("create user: %w", err)
	}

	return toUser(created), nil
}

// FindByID returns the user with the given id.
func (r *UsersRepository) FindByID(ctx context.Context, id string) (User, error) {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return User{}, ErrNotFound
	}

	found, err := r.client.Users.Get(ctx, parsed)
	if err != nil {
		if ent.IsNotFound(err) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("find user: %w", err)
	}

	return toUser(found), nil
}

// FindByEmail returns the user with the given email.
func (r *UsersRepository) FindByEmail(ctx context.Context, email string) (User, error) {
	found, err := r.client.Users.Query().
		Where(users.EmailEQ(email)).
		Only(ctx)
	if err != nil {
		if ent.IsNotFound(err) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("find user by email: %w", err)
	}

	return toUser(found), nil
}

// List returns users, optionally filtered by status.
func (r *UsersRepository) List(ctx context.Context, limit int, status string) ([]User, error) {
	query := r.client.Users.Query()

	if status != "" {
		query = query.Where(users.StatusEQ(status))
	}

	if limit > 0 {
		query = query.Limit(limit)
	}

	found, err := query.All(ctx)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}

	records := make([]User, 0, len(found))
	for _, user := range found {
		records = append(records, toUser(user))
	}

	return records, nil
}

// UpdateDisplayName changes a user's display name.
func (r *UsersRepository) UpdateDisplayName(ctx context.Context, id, displayName string) (User, error) {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return User{}, ErrNotFound
	}

	updated, err := r.client.Users.UpdateOneID(parsed).
		SetDisplayName(displayName).
		Save(ctx)
	if err != nil {
		if ent.IsNotFound(err) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("update user: %w", err)
	}

	return toUser(updated), nil
}

// Delete removes a user.
func (r *UsersRepository) Delete(ctx context.Context, id string) error {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return ErrNotFound
	}

	err = r.client.Users.DeleteOneID(parsed).Exec(ctx)
	if err != nil {
		if ent.IsNotFound(err) {
			return ErrNotFound
		}
		return fmt.Errorf("delete user: %w", err)
	}
	return nil
}

// Count returns the number of users, optionally filtered by status.
func (r *UsersRepository) Count(ctx context.Context, status string) (int, error) {
	query := r.client.Users.Query()

	if status != "" {
		query = query.Where(users.StatusEQ(status))
	}

	count, err := query.Count(ctx)
	if err != nil {
		return 0, fmt.Errorf("count users: %w", err)
	}

	return count, nil
}

// toUser maps an entity to the public shape.
func toUser(entity *ent.Users) User {
	roles := entity.Roles
	if roles == nil {
		roles = map[string]any{}
	}

	return User{
		ID:          entity.ID.String(),
		Email:       entity.Email,
		DisplayName: entity.DisplayName,
		Status:      entity.Status,
		Roles:       roles,
		Metadata:    entity.Metadata,
		CreatedAt:   entity.CreatedAt,
		UpdatedAt:   entity.UpdatedAt,
	}
}

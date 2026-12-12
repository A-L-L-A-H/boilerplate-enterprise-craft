// Package store provides in-memory implementations of the repositories.
package store

import (
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/craft/mono/apps/api-go/internal/domain"
)

// MemoryUsers is an in-memory user store.
//
// It exists to demonstrate the repository boundary; production deployments
// swap in a database-backed implementation without touching the HTTP layer.
type MemoryUsers struct {
	mu    sync.RWMutex
	users map[string]domain.User
}

// NewMemoryUsers builds an empty MemoryUsers.
func NewMemoryUsers() *MemoryUsers {
	return &MemoryUsers{users: make(map[string]domain.User)}
}

// Create inserts a user, returning domain.ErrConflict when the email is taken.
func (m *MemoryUsers) Create(email, displayName string) (domain.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, existing := range m.users {
		if existing.Email == email {
			return domain.User{}, domain.ErrConflict
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	user := domain.User{
		ID:          uuid.NewString(),
		Email:       email,
		DisplayName: displayName,
		Status:      "active",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	m.users[user.ID] = user
	return user, nil
}

// Get returns the user with the given id.
func (m *MemoryUsers) Get(id string) (domain.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	user, ok := m.users[id]
	if !ok {
		return domain.User{}, domain.ErrNotFound
	}
	return user, nil
}

// List returns up to limit users, ordered by creation time.
func (m *MemoryUsers) List(limit int) ([]domain.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	users := make([]domain.User, 0, len(m.users))
	for _, user := range m.users {
		users = append(users, user)
	}
	sort.Slice(users, func(i, j int) bool {
		return users[i].CreatedAt < users[j].CreatedAt
	})

	if limit > 0 && len(users) > limit {
		users = users[:limit]
	}
	return users, nil
}

// Delete removes the user with the given id.
func (m *MemoryUsers) Delete(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if _, ok := m.users[id]; !ok {
		return domain.ErrNotFound
	}
	delete(m.users, id)
	return nil
}

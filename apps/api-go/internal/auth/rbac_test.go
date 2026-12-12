package auth

import (
	"reflect"
	"testing"
)

func TestScopesForRolesExpandsTheSuperuserRole(t *testing.T) {
	scopes := ScopesForRoles([]string{"superuser"}, Roles)

	if len(scopes) != len(Roles.Scopes) {
		t.Fatalf("expected %d scopes, got %d", len(Roles.Scopes), len(scopes))
	}
	if !containsString(scopes, "users:write") {
		t.Fatal("expected the superuser to hold users:write")
	}
	if !containsString(scopes, "platform:admin") {
		t.Fatal("expected the superuser to hold platform:admin")
	}
}

func TestScopesForRolesExpandsANormalRole(t *testing.T) {
	scopes := ScopesForRoles([]string{"viewer"}, Roles)

	if !containsString(scopes, "users:read") {
		t.Fatal("expected the viewer to hold users:read")
	}
	if containsString(scopes, "users:write") {
		t.Fatal("expected the viewer not to hold users:write")
	}
}

func TestScopesForRolesIgnoresAnUnknownRole(t *testing.T) {
	scopes := ScopesForRoles([]string{"does-not-exist"}, Roles)

	if len(scopes) != 0 {
		t.Fatalf("expected no scopes, got %v", scopes)
	}
}

func TestScopesForRolesUnitesSeveralRoles(t *testing.T) {
	scopes := ScopesForRoles([]string{"viewer", "operator"}, Roles)

	if !containsString(scopes, "users:read") {
		t.Fatal("expected users:read")
	}
	if !containsString(scopes, "jobs:write") {
		t.Fatal("expected jobs:write")
	}
}

func TestScopesForRolesReturnsASortedDeDuplicatedList(t *testing.T) {
	scopes := ScopesForRoles([]string{"viewer", "viewer"}, Roles)

	seen := make(map[string]struct{}, len(scopes))
	for _, scope := range scopes {
		if _, ok := seen[scope]; ok {
			t.Fatalf("the scope %q is listed twice", scope)
		}
		seen[scope] = struct{}{}
	}

	sorted := append([]string{}, scopes...)
	for index := 1; index < len(sorted); index++ {
		if sorted[index-1] > sorted[index] {
			t.Fatalf("the scopes are not sorted: %v", scopes)
		}
	}
}

func TestPrincipalFromClaimsBuildsThePrincipal(t *testing.T) {
	principal := PrincipalFromClaims(AccessTokenClaims{
		Subject: "user-1",
		Email:   "ada@example.com",
		Roles:   []string{"viewer"},
	}, Roles)

	if principal.Subject != "user-1" {
		t.Fatalf("expected subject user-1, got %q", principal.Subject)
	}
	if principal.Email != "ada@example.com" {
		t.Fatalf("expected email ada@example.com, got %q", principal.Email)
	}
	if !reflect.DeepEqual(principal.Roles, []string{"viewer"}) {
		t.Fatalf("expected the roles [viewer], got %v", principal.Roles)
	}
	if !containsString(principal.Scopes, "users:read") {
		t.Fatalf("expected users:read, got %v", principal.Scopes)
	}
}

func TestPrincipalFromClaimsUnitesTheTokenScopesWithTheRoleScopes(t *testing.T) {
	principal := PrincipalFromClaims(AccessTokenClaims{
		Subject: "user-1",
		Roles:   []string{"viewer"},
		Scopes:  []string{"custom:scope"},
	}, Roles)

	if !containsString(principal.Scopes, "custom:scope") {
		t.Fatalf("expected custom:scope, got %v", principal.Scopes)
	}
	if !containsString(principal.Scopes, "users:read") {
		t.Fatalf("expected users:read, got %v", principal.Scopes)
	}
}

func TestPrincipalFromClaimsHandlesATokenWithoutRoles(t *testing.T) {
	principal := PrincipalFromClaims(AccessTokenClaims{Subject: "user-1"}, Roles)

	if len(principal.Roles) != 0 {
		t.Fatalf("expected no roles, got %v", principal.Roles)
	}
	if len(principal.Scopes) != 0 {
		t.Fatalf("expected no scopes, got %v", principal.Scopes)
	}
}

func TestPrincipalHasScope(t *testing.T) {
	principal := PrincipalFromClaims(AccessTokenClaims{Subject: "u", Roles: []string{"viewer"}}, Roles)

	if !principal.HasScope("") {
		t.Fatal("expected an empty requirement to be satisfied")
	}
	if !principal.HasScope("users:read") {
		t.Fatal("expected users:read to be held")
	}
	if principal.HasScope("users:delete") {
		t.Fatal("expected users:delete not to be held")
	}
	if !principal.HasAllScopes([]string{"users:read"}) {
		t.Fatal("expected every scope to be held")
	}
	if principal.HasAllScopes([]string{"users:read", "users:delete"}) {
		t.Fatal("expected the missing scope to be refused")
	}
}

func TestPrincipalHasRole(t *testing.T) {
	principal := PrincipalFromClaims(AccessTokenClaims{Subject: "u", Roles: []string{"admin"}}, Roles)

	if !principal.HasRole("admin") {
		t.Fatal("expected the admin role to be held")
	}
	if principal.HasRole("superuser") {
		t.Fatal("expected the superuser role not to be held")
	}
}

func TestScopesForRouteFindsAnExactRoute(t *testing.T) {
	if scopes := ScopesForRoute("GET", "/v1/users", Roles); !reflect.DeepEqual(scopes, []string{"users:read"}) {
		t.Fatalf("expected users:read, got %v", scopes)
	}
	if scopes := ScopesForRoute("POST", "/v1/users", Roles); !reflect.DeepEqual(scopes, []string{"users:write"}) {
		t.Fatalf("expected users:write, got %v", scopes)
	}
}

func TestScopesForRouteMatchesAPathWithAParameter(t *testing.T) {
	if scopes := ScopesForRoute("GET", "/v1/users/abc", Roles); !reflect.DeepEqual(scopes, []string{"users:read"}) {
		t.Fatalf("expected users:read, got %v", scopes)
	}
	if scopes := ScopesForRoute("DELETE", "/v1/users/abc", Roles); !reflect.DeepEqual(scopes, []string{"users:delete"}) {
		t.Fatalf("expected users:delete, got %v", scopes)
	}
}

func TestScopesForRouteFindsARouteWithATrailingSlash(t *testing.T) {
	if scopes := ScopesForRoute("GET", "/v1/users/", Roles); !reflect.DeepEqual(scopes, []string{"users:read"}) {
		t.Fatalf("expected users:read, got %v", scopes)
	}
}

func TestScopesForRouteIgnoresAnUnknownRoute(t *testing.T) {
	if scopes := ScopesForRoute("GET", "/v1/unknown", Roles); len(scopes) != 0 {
		t.Fatalf("expected no scopes, got %v", scopes)
	}
}

func TestScopesForRouteDescribesTheLoginRouteAsOpen(t *testing.T) {
	if scopes := ScopesForRoute("POST", "/v1/auth/login", Roles); len(scopes) != 0 {
		t.Fatalf("expected no scopes, got %v", scopes)
	}
}

func TestScopesForRouteIgnoresTheQueryString(t *testing.T) {
	if scopes := ScopesForRoute("GET", "/v1/users?page=2", Roles); !reflect.DeepEqual(scopes, []string{"users:read"}) {
		t.Fatalf("expected users:read, got %v", scopes)
	}
}

func TestNormalisePath(t *testing.T) {
	cases := []struct {
		path     string
		expected string
	}{
		{path: "/v1/users?page=2", expected: "/v1/users"},
		{path: "/v1/users/", expected: "/v1/users"},
		{path: "/", expected: "/"},
		{path: "", expected: "/"},
		{path: "/v1/users", expected: "/v1/users"},
	}

	for _, testCase := range cases {
		if got := NormalisePath(testCase.path); got != testCase.expected {
			t.Fatalf("NormalisePath(%q): expected %q, got %q", testCase.path, testCase.expected, got)
		}
	}
}

func TestTheCatalogueMatchesTheSharedFile(t *testing.T) {
	// The catalogue is the shared file, so the four runtimes cannot
	// disagree about which scope a role grants.
	if len(Roles.Scopes) != 11 {
		t.Fatalf("expected 11 scopes, got %d", len(Roles.Scopes))
	}
	if len(Roles.Roles) != 6 {
		t.Fatalf("expected 6 roles, got %d", len(Roles.Roles))
	}

	// The "$comment" entry of the catalogue documents the file, so it is
	// not a route.
	if _, ok := Roles.RouteScopes["$comment"]; ok {
		t.Fatal("expected the comment entry to be skipped")
	}
	if len(Roles.RouteScopes) != 9 {
		t.Fatalf("expected 9 routes, got %d", len(Roles.RouteScopes))
	}
}

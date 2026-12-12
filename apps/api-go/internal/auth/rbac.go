package auth

import (
	_ "embed"
	"encoding/json"
	"sort"
	"strings"
)

// rolesJSON is the shared role catalogue.
//
//go:embed roles.json
var rolesJSON []byte

// RoleDefinition is a role and the scopes it grants.
type RoleDefinition struct {
	// Description explains what the role is for.
	Description string `json:"description"`
	// Scopes are the scopes the role grants.
	Scopes []string `json:"scopes"`
}

// RoleCatalogue is the role catalogue, as declared in roles.json.
//
// The file is the source of truth, so the four runtimes cannot disagree
// about which scope a role grants.
type RoleCatalogue struct {
	// Scopes are every scope the platform knows.
	Scopes map[string]string `json:"scopes"`
	// Roles are every role, with the scopes it grants.
	Roles map[string]RoleDefinition `json:"roles"`
	// RouteScopes are the scopes each route requires.
	RouteScopes RouteScopes `json:"routeScopes"`
}

// RouteScopes are the scopes each route requires.
//
// The catalogue documents itself with a "$comment" entry that is not a
// list of scopes, so the entries that do not hold a list are skipped. The
// TypeScript service skips them too, because the entry has no space in
// its key and therefore never matches a method and a path.
type RouteScopes map[string][]string

// UnmarshalJSON reads the route scopes, skipping the entries that do not
// hold a list of scopes.
func (r *RouteScopes) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}

	scopes := make(RouteScopes, len(raw))
	for key, value := range raw {
		var list []string
		if err := json.Unmarshal(value, &list); err != nil {
			continue
		}
		scopes[key] = list
	}

	*r = scopes
	return nil
}

// Roles is the shared role catalogue.
var Roles = mustLoadCatalogue(rolesJSON)

// mustLoadCatalogue parses the embedded catalogue.
//
// The file is embedded at build time and validated by the tests, so a
// malformed catalogue is a build-time problem rather than a runtime one.
func mustLoadCatalogue(raw []byte) RoleCatalogue {
	var catalogue RoleCatalogue
	if err := json.Unmarshal(raw, &catalogue); err != nil {
		panic("auth: the embedded role catalogue is not valid JSON: " + err.Error())
	}
	if len(catalogue.Scopes) == 0 || len(catalogue.Roles) == 0 {
		panic("auth: the embedded role catalogue is empty")
	}
	return catalogue
}

// ScopesForRoles expands a set of roles into the scopes they grant.
//
// A role that grants "*" holds every scope the platform knows. The
// expansion is de-duplicated and sorted, so a caller never has to know
// which role granted which scope.
func ScopesForRoles(roles []string, catalogue RoleCatalogue) []string {
	scopes := make(map[string]struct{})

	for _, role := range roles {
		definition, ok := catalogue.Roles[role]
		if !ok {
			continue
		}

		for _, scope := range definition.Scopes {
			if scope == "*" {
				for every := range catalogue.Scopes {
					scopes[every] = struct{}{}
				}
				continue
			}
			scopes[scope] = struct{}{}
		}
	}

	return sortedKeys(scopes)
}

// PrincipalFromClaims builds the principal a token describes.
//
// The scopes are the union of the scopes on the token and the scopes its
// roles grant, so a caller can grant a scope either way.
func PrincipalFromClaims(claims AccessTokenClaims, catalogue RoleCatalogue) Principal {
	scopes := make(map[string]struct{})

	for _, scope := range ScopesForRoles(claims.Roles, catalogue) {
		scopes[scope] = struct{}{}
	}
	for _, scope := range claims.Scopes {
		scopes[scope] = struct{}{}
	}

	return Principal{
		Subject: claims.Subject,
		Email:   claims.Email,
		Roles:   append([]string{}, claims.Roles...),
		Scopes:  sortedKeys(scopes),
		Tenant:  claims.Tenant,
	}
}

// ScopesForRoute returns the scopes a route requires.
//
// The lookup is by method and path, with the path parameters collapsed, so
// "/v1/users/{id}" matches a request to "/v1/users/abc".
func ScopesForRoute(method, path string, catalogue RoleCatalogue) []string {
	normalised := NormalisePath(path)
	upper := strings.ToUpper(method)

	if exact, ok := catalogue.RouteScopes[upper+" "+normalised]; ok {
		return exact
	}

	// A path with parameters is matched by collapsing the segments, so
	// "/v1/users/abc" resolves to "/v1/users/{id}".
	segments := splitSegments(normalised)
	for key, scopes := range catalogue.RouteScopes {
		separator := strings.Index(key, " ")
		if separator < 0 {
			continue
		}

		if key[:separator] != upper {
			continue
		}

		keySegments := splitSegments(key[separator+1:])
		if len(keySegments) != len(segments) {
			continue
		}

		matches := true
		for index, segment := range keySegments {
			if strings.HasPrefix(segment, "{") {
				continue
			}
			if segment != segments[index] {
				matches = false
				break
			}
		}
		if matches {
			return scopes
		}
	}

	return nil
}

// NormalisePath collapses a request path into the shape the catalogue uses.
func NormalisePath(path string) string {
	withoutQuery := path
	if index := strings.Index(withoutQuery, "?"); index >= 0 {
		withoutQuery = withoutQuery[:index]
	}

	trimmed := strings.TrimRight(withoutQuery, "/")
	if trimmed == "" {
		return "/"
	}
	return trimmed
}

// splitSegments splits a path into its non-empty segments.
func splitSegments(path string) []string {
	parts := strings.Split(path, "/")
	segments := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" {
			continue
		}
		segments = append(segments, part)
	}
	return segments
}

// sortedKeys returns the keys of a set, sorted.
func sortedKeys(set map[string]struct{}) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

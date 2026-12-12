package module

import (
	"context"
	"strings"
	"testing"
)

func testManifest(id string, requires ...string) Manifest {
	return Manifest{
		ID:       id,
		Version:  "1.0.0",
		Platform: ">=0.1.0",
		Provides: []Capability{CapabilityHTTPRoutes},
		Requires: requires,
	}
}

func TestManifestValidateAcceptsMinimal(t *testing.T) {
	issues := testManifest("users").Validate()
	if len(issues) != 0 {
		t.Fatalf("expected no issues, got %d: %v", len(issues), issues)
	}
}

func TestManifestValidateRejectsBadID(t *testing.T) {
	manifest := testManifest("Users_Module")
	issues := manifest.Validate()
	if len(issues) == 0 {
		t.Fatal("expected an issue for a non-kebab-case id")
	}
	if issues[0].Rule != "id.format" {
		t.Fatalf("expected rule id.format, got %q", issues[0].Rule)
	}
}

func TestManifestValidateRejectsSelfDependency(t *testing.T) {
	manifest := testManifest("users", "users")
	issues := manifest.Validate()

	found := false
	for _, issue := range issues {
		if issue.Rule == "requires.selfReference" {
			found = true
		}
	}
	if !found {
		t.Fatal("expected requires.selfReference issue")
	}
}

func TestManifestValidateRejectsDuplicateRoute(t *testing.T) {
	manifest := testManifest("users")
	manifest.Routes = []Route{
		{Method: "get", Path: "/v1/users"},
		{Method: "get", Path: "/v1/users"},
	}

	issues := manifest.Validate()
	found := false
	for _, issue := range issues {
		if issue.Rule == "routes.uniqueItems" {
			found = true
		}
	}
	if !found {
		t.Fatal("expected routes.uniqueItems issue")
	}
}

func TestParseManifest(t *testing.T) {
	source := []byte(`
id: users
version: 1.0.0
platform: ">=0.1.0"
provides:
  - http.routes
  - db.tables
routes:
  - method: get
    path: /v1/users
`)

	manifest, err := ParseManifest(source)
	if err != nil {
		t.Fatalf("parse manifest: %v", err)
	}
	if manifest.ID != "users" {
		t.Errorf("expected id users, got %q", manifest.ID)
	}
	if len(manifest.Provides) != 2 {
		t.Errorf("expected 2 capabilities, got %d", len(manifest.Provides))
	}
	if len(manifest.Routes) != 1 {
		t.Errorf("expected 1 route, got %d", len(manifest.Routes))
	}
	if !manifest.Routes[0].RequiresAuth() {
		t.Error("expected the route to require authentication by default")
	}
}

func TestParseManifestRejectsInvalid(t *testing.T) {
	_, err := ParseManifest([]byte("id: Bad_Id\nversion: 1.0.0\n"))
	if err == nil {
		t.Fatal("expected an error for an invalid manifest")
	}
	if !strings.Contains(err.Error(), "manifest validation failed") {
		t.Fatalf("unexpected error message: %v", err)
	}
}

func TestRegistryResolvesDependencyOrder(t *testing.T) {
	registry := NewRegistry()

	if err := registry.Register(Definition{Manifest: testManifest("c", "b")}); err != nil {
		t.Fatalf("register c: %v", err)
	}
	if err := registry.Register(Definition{Manifest: testManifest("b", "a")}); err != nil {
		t.Fatalf("register b: %v", err)
	}
	if err := registry.Register(Definition{Manifest: testManifest("a")}); err != nil {
		t.Fatalf("register a: %v", err)
	}

	ordered, err := registry.ResolveOrder()
	if err != nil {
		t.Fatalf("resolve order: %v", err)
	}

	got := []string{ordered[0].Manifest.ID, ordered[1].Manifest.ID, ordered[2].Manifest.ID}
	want := []string{"a", "b", "c"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("expected order %v, got %v", want, got)
		}
	}
}

func TestRegistryStartsModulesInDependencyOrder(t *testing.T) {
	registry := NewRegistry()
	order := []string{}

	for _, id := range []string{"c", "b", "a"} {
		requirements := []string{}
		if id == "c" {
			requirements = []string{"b"}
		}
		if id == "b" {
			requirements = []string{"a"}
		}

		moduleID := id
		err := registry.Register(Definition{
			Manifest: testManifest(moduleID, requirements...),
			Register: func(context.Context, Context) error {
				order = append(order, moduleID)
				return nil
			},
		})
		if err != nil {
			t.Fatalf("register %s: %v", moduleID, err)
		}
	}

	if _, err := registry.Start(context.Background()); err != nil {
		t.Fatalf("start: %v", err)
	}

	if strings.Join(order, ",") != "a,b,c" {
		t.Fatalf("expected start order a,b,c, got %v", order)
	}
}

func TestRegistryDetectsCycle(t *testing.T) {
	registry := NewRegistry()
	_ = registry.Register(Definition{Manifest: testManifest("a", "b")})
	_ = registry.Register(Definition{Manifest: testManifest("b", "a")})

	if _, err := registry.ResolveOrder(); err == nil {
		t.Fatal("expected a cycle error")
	}
}

func TestRegistryReportsMissingDependency(t *testing.T) {
	registry := NewRegistry()
	_ = registry.Register(Definition{Manifest: testManifest("a", "missing")})

	if _, err := registry.ResolveOrder(); err == nil {
		t.Fatal("expected a missing dependency error")
	}
}

func TestRegistryRejectsDuplicateID(t *testing.T) {
	registry := NewRegistry()
	_ = registry.Register(Definition{Manifest: testManifest("users")})

	if err := registry.Register(Definition{Manifest: testManifest("users")}); err == nil {
		t.Fatal("expected a duplicate id error")
	}
}

func TestRegistryMatchesRoute(t *testing.T) {
	registry := NewRegistry()
	_ = registry.Register(Definition{
		Manifest: testManifest("users"),
		Routes: map[string]Handler{
			"/": func(context.Context, Request) (Response, error) {
				return Response{Status: 200, Body: "root"}, nil
			},
			"/42": func(context.Context, Request) (Response, error) {
				return Response{Status: 200, Body: "specific"}, nil
			},
		},
	})

	handler, registered, ok := registry.Match("/users/42")
	if !ok {
		t.Fatal("expected a route match")
	}
	if registered.Manifest.ID != "users" {
		t.Fatalf("expected the users module, got %q", registered.Manifest.ID)
	}

	response, err := handler(context.Background(), Request{})
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if response.Body != "specific" {
		t.Fatalf("expected the specific route to win, got %v", response.Body)
	}
}

func TestRegistryStopsInReverseOrder(t *testing.T) {
	registry := NewRegistry()
	order := []string{}

	for _, id := range []string{"b", "a"} {
		requirements := []string{}
		if id == "b" {
			requirements = []string{"a"}
		}
		moduleID := id
		_ = registry.Register(Definition{
			Manifest: testManifest(moduleID, requirements...),
			Dispose: func(context.Context, Context) error {
				order = append(order, moduleID)
				return nil
			},
		})
	}

	if err := registry.Stop(context.Background()); err != nil {
		t.Fatalf("stop: %v", err)
	}

	if strings.Join(order, ",") != "b,a" {
		t.Fatalf("expected stop order b,a, got %v", order)
	}
}

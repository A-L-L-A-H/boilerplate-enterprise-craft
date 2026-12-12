package module

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"sort"
	"strings"
)

// Request is a request handled by a module.
//
// The shape is deliberately framework-neutral: the HTTP runtime adapts
// whatever framework it uses into this structure.
type Request struct {
	Method    string
	Path      string
	Query     map[string][]string
	Body      any
	Headers   map[string]string
	Principal *Principal
}

// Principal is the authenticated caller.
type Principal struct {
	Subject string
	Roles   []string
	Scopes  []string
	Tenant  string
}

// Response is a response produced by a module.
type Response struct {
	Status  int
	Headers map[string]string
	Body    any
}

// Handler handles a module request.
type Handler func(context.Context, Request) (Response, error)

// Context is handed to a module when it is registered.
type Context struct {
	Manifest Manifest
	ModuleID string
	Config   map[string]any
	Logger   *slog.Logger
}

// Definition is a module definition.
type Definition struct {
	Manifest Manifest
	Routes   map[string]Handler
	Tables   map[string]any
	Jobs     map[string]JobHandler
	Events   map[string]EventHandler
	Register func(context.Context, Context) error
	Dispose  func(context.Context, Context) error
}

// JobHandler runs a background job.
type JobHandler func(context.Context, Context) error

// EventHandler handles a published event.
type EventHandler func(context.Context, any, Context) error

// Registered is a module that has been registered.
type Registered struct {
	Manifest   Manifest
	Definition Definition
	Context    Context
}

// Registry holds the modules of a service.
//
// Modules are registered in any order; the registry resolves the load
// order from the Requires field so a module is always initialised after
// everything it depends on.
type Registry struct {
	modules map[string]*Registered
	resolve func(Manifest) map[string]any
	newLog  func(string) *slog.Logger
	ordered []*Registered
}

// NewRegistry builds an empty registry.
func NewRegistry() *Registry {
	return &Registry{
		modules: make(map[string]*Registered),
		resolve: func(Manifest) map[string]any { return map[string]any{} },
		newLog: func(id string) *slog.Logger {
			return slog.Default().With("module", id)
		},
	}
}

// WithConfigResolver sets the function that resolves a module's configuration.
func (r *Registry) WithConfigResolver(resolve func(Manifest) map[string]any) *Registry {
	r.resolve = resolve
	return r
}

// WithLoggerFactory sets the function that builds a module's logger.
func (r *Registry) WithLoggerFactory(factory func(string) *slog.Logger) *Registry {
	r.newLog = factory
	return r
}

// Register adds a module to the registry.
func (r *Registry) Register(definition Definition) error {
	id := definition.Manifest.ID
	if _, exists := r.modules[id]; exists {
		return fmt.Errorf("module %q is already registered", id)
	}

	if issues := definition.Manifest.Validate(); len(issues) > 0 {
		return fmt.Errorf("module %q has an invalid manifest:\n%s", id, FormatIssues(issues))
	}

	r.modules[id] = &Registered{
		Manifest:   definition.Manifest,
		Definition: definition,
		Context: Context{
			Manifest: definition.Manifest,
			ModuleID: id,
			Config:   r.resolve(definition.Manifest),
			Logger:   r.newLog(id),
		},
	}
	r.ordered = nil

	return nil
}

// ResolveOrder returns the modules in dependency order.
func (r *Registry) ResolveOrder() ([]*Registered, error) {
	if r.ordered != nil {
		return r.ordered, nil
	}

	ids := make([]string, 0, len(r.modules))
	for id := range r.modules {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	byId := make(map[string]*Registered, len(r.modules))
	for _, id := range ids {
		byId[id] = r.modules[id]
	}

	var missing []string
	for _, id := range ids {
		for _, dependency := range r.modules[id].Manifest.Requires {
			if _, ok := byId[dependency]; !ok {
				missing = append(missing, fmt.Sprintf("%s requires %q which is not registered", id, dependency))
			}
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("unresolved module dependencies:\n  %s", strings.Join(missing, "\n  "))
	}

	const (
		unvisited = 0
		visiting  = 1
		done      = 2
	)

	state := make(map[string]int, len(r.modules))
	var stack []string
	ordered := make([]*Registered, 0, len(r.modules))

	var visit func(id string) error
	visit = func(id string) error {
		switch state[id] {
		case done:
			return nil
		case visiting:
			start := 0
			for i, entry := range stack {
				if entry == id {
					start = i
					break
				}
			}
			cycle := append(append([]string{}, stack[start:]...), id)
			return fmt.Errorf("module dependency cycle detected: %s", strings.Join(cycle, " -> "))
		}

		state[id] = visiting
		stack = append(stack, id)

		for _, dependency := range byId[id].Manifest.Requires {
			if err := visit(dependency); err != nil {
				return err
			}
		}

		stack = stack[:len(stack)-1]
		state[id] = done
		ordered = append(ordered, byId[id])

		return nil
	}

	for _, id := range ids {
		if err := visit(id); err != nil {
			return nil, err
		}
	}

	r.ordered = ordered
	return ordered, nil
}

// Start resolves the load order and initialises every module.
func (r *Registry) Start(ctx context.Context) ([]*Registered, error) {
	ordered, err := r.ResolveOrder()
	if err != nil {
		return nil, err
	}

	started := make([]*Registered, 0, len(ordered))
	for _, registered := range ordered {
		if registered.Definition.Register != nil {
			if err := registered.Definition.Register(ctx, registered.Context); err != nil {
				// Unwind in reverse order so a partial start leaves nothing behind.
				for i := len(started) - 1; i >= 0; i-- {
					if started[i].Definition.Dispose != nil {
						_ = started[i].Definition.Dispose(ctx, started[i].Context)
					}
				}
				return nil, fmt.Errorf("module %q failed to start: %w", registered.Manifest.ID, err)
			}
		}
		started = append(started, registered)
	}

	return started, nil
}

// Stop disposes every module in reverse dependency order.
func (r *Registry) Stop(ctx context.Context) error {
	ordered, err := r.ResolveOrder()
	if err != nil {
		return err
	}

	var firstErr error
	for i := len(ordered) - 1; i >= 0; i-- {
		if ordered[i].Definition.Dispose == nil {
			continue
		}
		if err := ordered[i].Definition.Dispose(ctx, ordered[i].Context); err != nil && firstErr == nil {
			firstErr = fmt.Errorf("module %q failed to stop: %w", ordered[i].Manifest.ID, err)
		}
	}

	return firstErr
}

// Get returns a registered module by id.
func (r *Registry) Get(id string) (*Registered, bool) {
	registered, ok := r.modules[id]
	return registered, ok
}

// Match finds the handler for a request path.
//
// The longest matching prefix wins, so a module can expose a specific
// route alongside a catch-all.
func (r *Registry) Match(path string) (Handler, *Registered, bool) {
	type candidate struct {
		handler    Handler
		registered *Registered
		length     int
	}

	var best *candidate

	for _, registered := range r.modules {
		prefix := "/" + registered.Manifest.ID
		if !strings.HasPrefix(path, prefix) {
			continue
		}

		for routePath, handler := range registered.Definition.Routes {
			fullPath := prefix + routePath
			if routePath == "/" {
				fullPath = prefix
			}

			matches := fullPath == path || (strings.HasPrefix(path, fullPath+"/") && fullPath != "/")
			if !matches {
				continue
			}

			if best == nil || len(fullPath) > best.length {
				best = &candidate{handler: handler, registered: registered, length: len(fullPath)}
			}
		}
	}

	if best == nil {
		return nil, nil, false
	}
	return best.handler, best.registered, true
}

// Tables returns every table declaration, keyed by table name.
func (r *Registry) Tables() (map[string]any, error) {
	ordered, err := r.ResolveOrder()
	if err != nil {
		return nil, err
	}

	tables := make(map[string]any)
	for _, registered := range ordered {
		for name, schema := range registered.Definition.Tables {
			if _, ok := tables[name]; ok {
				return nil, fmt.Errorf("table %q is declared more than once", name)
			}
			tables[name] = schema
		}
	}

	return tables, nil
}

// LoadManifest reads and validates a manifest from a YAML file.
func LoadManifest(path string) (Manifest, error) {
	source, err := os.ReadFile(path)
	if err != nil {
		return Manifest{}, fmt.Errorf("cannot read manifest at %s: %w", path, err)
	}

	manifest, err := ParseManifest(source)
	if err != nil {
		return Manifest{}, err
	}

	return manifest, nil
}

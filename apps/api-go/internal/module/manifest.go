// Package module implements the Craft module contract for Go services.
//
// The types and rules here mirror packages/module-manifest exactly, so a
// manifest written for one runtime behaves identically in all four.
package module

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Capability is a capability a module can contribute to the platform.
type Capability string

// The capabilities a module may declare.
const (
	CapabilityHTTPRoutes  Capability = "http.routes"
	CapabilityDBTables    Capability = "db.tables"
	CapabilityJobs        Capability = "jobs"
	CapabilityEvents      Capability = "events"
	CapabilityPolicies    Capability = "policies"
	CapabilityCLICommands Capability = "cli.commands"
)

var validCapabilities = map[Capability]struct{}{
	CapabilityHTTPRoutes:  {},
	CapabilityDBTables:    {},
	CapabilityJobs:        {},
	CapabilityEvents:      {},
	CapabilityPolicies:    {},
	CapabilityCLICommands: {},
}

// ConfigType is the type of a configuration value.
type ConfigType string

// The configuration value types a module may declare.
const (
	ConfigTypeString  ConfigType = "string"
	ConfigTypeInteger ConfigType = "integer"
	ConfigTypeNumber  ConfigType = "number"
	ConfigTypeBoolean ConfigType = "boolean"
	ConfigTypeArray   ConfigType = "array"
	ConfigTypeObject  ConfigType = "object"
)

var validConfigTypes = map[ConfigType]struct{}{
	ConfigTypeString:  {},
	ConfigTypeInteger: {},
	ConfigTypeNumber:  {},
	ConfigTypeBoolean: {},
	ConfigTypeArray:   {},
	ConfigTypeObject:  {},
}

// ConfigKey is a configuration key a module reads.
type ConfigKey struct {
	Key         string     `yaml:"key" json:"key"`
	Type        ConfigType `yaml:"type" json:"type"`
	Default     any        `yaml:"default,omitempty" json:"default,omitempty"`
	Required    bool       `yaml:"required,omitempty" json:"required,omitempty"`
	Description string     `yaml:"description,omitempty" json:"description,omitempty"`
	Secret      bool       `yaml:"secret,omitempty" json:"secret,omitempty"`
}

// SloAvailability is the availability objective of a module.
type SloAvailability struct {
	Target float64 `yaml:"target" json:"target"`
	Window string  `yaml:"window,omitempty" json:"window,omitempty"`
}

// SloLatency is the latency objective of a module.
type SloLatency struct {
	Target      float64 `yaml:"target" json:"target"`
	ThresholdMs int     `yaml:"threshold_ms" json:"threshold_ms"`
}

// Slo is the set of objectives a module is held to.
type Slo struct {
	Availability SloAvailability `yaml:"availability" json:"availability"`
	Latency      SloLatency      `yaml:"latency" json:"latency"`
}

// Route is an HTTP route a module contributes.
type Route struct {
	Method      string   `yaml:"method" json:"method"`
	Path        string   `yaml:"path" json:"path"`
	OperationID string   `yaml:"operation_id,omitempty" json:"operation_id,omitempty"`
	Auth        *bool    `yaml:"auth,omitempty" json:"auth,omitempty"`
	Scopes      []string `yaml:"scopes,omitempty" json:"scopes,omitempty"`
}

// RequiresAuth reports whether the route needs an authenticated principal.
func (r Route) RequiresAuth() bool {
	return r.Auth == nil || *r.Auth
}

// Table is a table a module owns.
type Table struct {
	Name        string `yaml:"name" json:"name"`
	Description string `yaml:"description,omitempty" json:"description,omitempty"`
}

// Job is a background job a module schedules.
type Job struct {
	Name        string `yaml:"name" json:"name"`
	Schedule    string `yaml:"schedule" json:"schedule"`
	Description string `yaml:"description,omitempty" json:"description,omitempty"`
}

// Event is an event type a module publishes or subscribes to.
type Event struct {
	Name        string `yaml:"name" json:"name"`
	Publishes   bool   `yaml:"publishes,omitempty" json:"publishes,omitempty"`
	Subscribes  bool   `yaml:"subscribes,omitempty" json:"subscribes,omitempty"`
	Description string `yaml:"description,omitempty" json:"description,omitempty"`
}

// Maintainer is a module maintainer.
type Maintainer struct {
	Name  string `yaml:"name" json:"name"`
	Email string `yaml:"email,omitempty" json:"email,omitempty"`
}

// Manifest is the declarative contract of a module.
type Manifest struct {
	ID          string       `yaml:"id" json:"id"`
	Version     string       `yaml:"version" json:"version"`
	Platform    string       `yaml:"platform" json:"platform"`
	Description string       `yaml:"description,omitempty" json:"description,omitempty"`
	Maintainers []Maintainer `yaml:"maintainers,omitempty" json:"maintainers,omitempty"`
	Provides    []Capability `yaml:"provides" json:"provides"`
	Requires    []string     `yaml:"requires,omitempty" json:"requires,omitempty"`
	Config      []ConfigKey  `yaml:"config,omitempty" json:"config,omitempty"`
	SLO         *Slo         `yaml:"slo,omitempty" json:"slo,omitempty"`
	Routes      []Route      `yaml:"routes,omitempty" json:"routes,omitempty"`
	Tables      []Table      `yaml:"tables,omitempty" json:"tables,omitempty"`
	Jobs        []Job        `yaml:"jobs,omitempty" json:"jobs,omitempty"`
	Events      []Event      `yaml:"events,omitempty" json:"events,omitempty"`
}

// Issue is a single problem found in a manifest.
type Issue struct {
	Path    string
	Message string
	Rule    string
}

var (
	idPattern       = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	versionPattern  = regexp.MustCompile(`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`)
	tablePattern    = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)
	eventPattern    = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$`)
	configKeyRegex  = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)
	windowPattern   = regexp.MustCompile(`^\d+[smhdwy]$`)
	platformPattern = regexp.MustCompile(`^[\s\^~><=v\d.|*]+$`)
)

// normalizeScalar renders a YAML scalar as the canonical string every
// runtime agrees on.
//
// A YAML scalar such as `1.0` parses as a float. Rendering it as `1`
// would disagree with the runtimes that preserve the literal form, so an
// integral float keeps one decimal place.
func normalizeScalar(value any) string {
	switch typed := value.(type) {
	case nil:
		return ""
	case string:
		return typed
	case float64:
		if typed == math.Trunc(typed) {
			return strconv.FormatFloat(typed, 'f', 1, 64)
		}
		return strconv.FormatFloat(typed, 'f', -1, 64)
	case float32:
		return normalizeScalar(float64(typed))
	case int:
		return strconv.Itoa(typed)
	case int64:
		return strconv.FormatInt(typed, 10)
	case bool:
		return strconv.FormatBool(typed)
	default:
		return fmt.Sprintf("%v", typed)
	}
}

// Validate checks a manifest and returns every problem found.
func (m Manifest) Validate() []Issue {
	issues := []Issue{}

	if m.ID == "" {
		issues = append(issues, Issue{Path: "id", Message: "id is required", Rule: "id.required"})
	} else if !idPattern.MatchString(m.ID) {
		issues = append(issues, Issue{
			Path:    "id",
			Message: fmt.Sprintf("id %q must be lower kebab-case", m.ID),
			Rule:    "id.format",
		})
	}

	if m.Version == "" {
		issues = append(issues, Issue{Path: "version", Message: "version is required", Rule: "version.required"})
	} else if !versionPattern.MatchString(m.Version) {
		issues = append(issues, Issue{
			Path:    "version",
			Message: fmt.Sprintf("version %q must be semantic (major.minor.patch)", m.Version),
			Rule:    "version.format",
		})
	}

	if m.Platform == "" {
		issues = append(issues, Issue{Path: "platform", Message: "platform is required", Rule: "platform.required"})
	} else if !platformPattern.MatchString(m.Platform) {
		issues = append(issues, Issue{
			Path:    "platform",
			Message: fmt.Sprintf("platform %q is not a valid version range", m.Platform),
			Rule:    "platform.format",
		})
	}

	if len(m.Provides) == 0 {
		issues = append(issues, Issue{
			Path:    "provides",
			Message: "provides must list at least one capability",
			Rule:    "provides.minItems",
		})
	}
	seenProvides := map[Capability]struct{}{}
	for i, capability := range m.Provides {
		if _, ok := validCapabilities[capability]; !ok {
			issues = append(issues, Issue{
				Path:    fmt.Sprintf("provides[%d]", i),
				Message: fmt.Sprintf("unknown capability %q", capability),
				Rule:    "provides.enum",
			})
			continue
		}
		if _, ok := seenProvides[capability]; ok {
			issues = append(issues, Issue{
				Path:    fmt.Sprintf("provides[%d]", i),
				Message: fmt.Sprintf("duplicate capability %q", capability),
				Rule:    "provides.uniqueItems",
			})
		}
		seenProvides[capability] = struct{}{}
	}

	seenRequires := map[string]struct{}{}
	for i, dependency := range m.Requires {
		if !idPattern.MatchString(dependency) {
			issues = append(issues, Issue{
				Path:    fmt.Sprintf("requires[%d]", i),
				Message: fmt.Sprintf("dependency %q must be lower kebab-case", dependency),
				Rule:    "requires.format",
			})
			continue
		}
		if _, ok := seenRequires[dependency]; ok {
			issues = append(issues, Issue{
				Path:    fmt.Sprintf("requires[%d]", i),
				Message: fmt.Sprintf("duplicate dependency %q", dependency),
				Rule:    "requires.uniqueItems",
			})
		}
		seenRequires[dependency] = struct{}{}
	}
	if _, ok := seenRequires[m.ID]; ok {
		issues = append(issues, Issue{
			Path:    "requires",
			Message: fmt.Sprintf("module %q cannot require itself", m.ID),
			Rule:    "requires.selfReference",
		})
	}

	seenConfig := map[string]struct{}{}
	for i, entry := range m.Config {
		path := fmt.Sprintf("config[%d]", i)
		if !configKeyRegex.MatchString(entry.Key) {
			issues = append(issues, Issue{
				Path:    path + ".key",
				Message: fmt.Sprintf("config key %q must be upper snake case", entry.Key),
				Rule:    "config.key.format",
			})
		} else if _, ok := seenConfig[entry.Key]; ok {
			issues = append(issues, Issue{
				Path:    path + ".key",
				Message: fmt.Sprintf("duplicate config key %q", entry.Key),
				Rule:    "config.key.uniqueItems",
			})
		} else {
			seenConfig[entry.Key] = struct{}{}
		}

		if _, ok := validConfigTypes[entry.Type]; !ok {
			issues = append(issues, Issue{
				Path:    path + ".type",
				Message: fmt.Sprintf("config type %q is not a known type", entry.Type),
				Rule:    "config.type.enum",
			})
		}
	}

	if m.SLO != nil {
		if m.SLO.Availability.Target < 0.9 || m.SLO.Availability.Target > 1 {
			issues = append(issues, Issue{
				Path:    "slo.availability.target",
				Message: "availability target must be between 0.9 and 1",
				Rule:    "slo.availability.range",
			})
		}
		if m.SLO.Availability.Window != "" && !windowPattern.MatchString(m.SLO.Availability.Window) {
			issues = append(issues, Issue{
				Path:    "slo.availability.window",
				Message: fmt.Sprintf("availability window %q must look like 30d", m.SLO.Availability.Window),
				Rule:    "slo.availability.window.format",
			})
		}
		if m.SLO.Latency.Target < 0.5 || m.SLO.Latency.Target > 1 {
			issues = append(issues, Issue{
				Path:    "slo.latency.target",
				Message: "latency target must be between 0.5 and 1",
				Rule:    "slo.latency.range",
			})
		}
		if m.SLO.Latency.ThresholdMs < 1 {
			issues = append(issues, Issue{
				Path:    "slo.latency.threshold_ms",
				Message: "latency threshold_ms must be a positive integer",
				Rule:    "slo.latency.threshold",
			})
		}
	}

	seenRoutes := map[string]struct{}{}
	for i, route := range m.Routes {
		path := fmt.Sprintf("routes[%d]", i)
		if !strings.HasPrefix(route.Path, "/") {
			issues = append(issues, Issue{
				Path:    path + ".path",
				Message: "path must start with a slash",
				Rule:    "routes.path",
			})
		}
		signature := strings.ToUpper(route.Method) + " " + route.Path
		if _, ok := seenRoutes[signature]; ok {
			issues = append(issues, Issue{
				Path:    path,
				Message: fmt.Sprintf("duplicate route %q", signature),
				Rule:    "routes.uniqueItems",
			})
		}
		seenRoutes[signature] = struct{}{}
	}

	seenTables := map[string]struct{}{}
	for i, table := range m.Tables {
		path := fmt.Sprintf("tables[%d]", i)
		if !tablePattern.MatchString(table.Name) {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("table name %q must be lower snake case", table.Name),
				Rule:    "tables.name.format",
			})
		} else if _, ok := seenTables[table.Name]; ok {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("duplicate table %q", table.Name),
				Rule:    "tables.name.uniqueItems",
			})
		} else {
			seenTables[table.Name] = struct{}{}
		}
	}

	seenJobs := map[string]struct{}{}
	for i, job := range m.Jobs {
		path := fmt.Sprintf("jobs[%d]", i)
		if !idPattern.MatchString(job.Name) {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("job name %q must be lower kebab-case", job.Name),
				Rule:    "jobs.name.format",
			})
		} else if _, ok := seenJobs[job.Name]; ok {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("duplicate job %q", job.Name),
				Rule:    "jobs.name.uniqueItems",
			})
		} else {
			seenJobs[job.Name] = struct{}{}
		}
		if job.Schedule == "" {
			issues = append(issues, Issue{
				Path:    path + ".schedule",
				Message: "schedule is required",
				Rule:    "jobs.schedule.required",
			})
		}
	}

	seenEvents := map[string]struct{}{}
	for i, event := range m.Events {
		path := fmt.Sprintf("events[%d]", i)
		if !eventPattern.MatchString(event.Name) {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("event name %q must be dotted lower case, e.g. users.created", event.Name),
				Rule:    "events.name.format",
			})
		} else if _, ok := seenEvents[event.Name]; ok {
			issues = append(issues, Issue{
				Path:    path + ".name",
				Message: fmt.Sprintf("duplicate event %q", event.Name),
				Rule:    "events.name.uniqueItems",
			})
		} else {
			seenEvents[event.Name] = struct{}{}
		}
	}

	return issues
}

// FormatIssues renders validation issues as a readable report.
func FormatIssues(issues []Issue) string {
	lines := make([]string, 0, len(issues))
	for _, issue := range issues {
		path := issue.Path
		if path == "" {
			path = "(root)"
		}
		lines = append(lines, fmt.Sprintf("  - %s: %s [%s]", path, issue.Message, issue.Rule))
	}
	return "manifest validation failed:\n" + strings.Join(lines, "\n")
}

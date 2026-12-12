//! The Craft module contract for Rust services.
//!
//! The types and rules here mirror `packages/module-manifest` exactly, so a
//! manifest written for one runtime behaves identically in all four.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::{Deserialize, Serialize};

mod registry;

pub use registry::*;

/// A capability a module can contribute to the platform.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Capability {
    /// HTTP routes.
    HttpRoutes,
    /// Database tables.
    DbTables,
    /// Background jobs.
    Jobs,
    /// Event handlers.
    Events,
    /// Access policies.
    Policies,
    /// Command line commands.
    CliCommands,
    /// A capability the platform does not recognise.
    ///
    /// Parsing preserves the unknown value rather than failing, so the
    /// validator can report it as `provides.enum`.
    Unknown(String),
}

// The wire form contains dots, so it is serialised explicitly rather than
// through a `rename_all` rule.
impl Serialize for Capability {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl Capability {
    /// Whether the platform recognises this capability.
    pub fn is_known(&self) -> bool {
        !matches!(self, Capability::Unknown(_))
    }
}

impl<'de> Deserialize<'de> for Capability {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // Parsing stays lenient: an unknown capability reaches the
        // validator and is reported as `provides.enum`, rather than
        // failing during deserialization. The same rule holds in every
        // runtime.
        let raw = String::deserialize(deserializer)?;
        Ok(match raw.as_str() {
            "http.routes" => Capability::HttpRoutes,
            "db.tables" => Capability::DbTables,
            "jobs" => Capability::Jobs,
            "events" => Capability::Events,
            "policies" => Capability::Policies,
            "cli.commands" => Capability::CliCommands,
            // Preserved verbatim so the validator can report it.
            other => Capability::Unknown(other.to_owned()),
        })
    }
}

impl Capability {
    /// The wire representation of the capability.
    pub fn as_str(&self) -> &str {
        match self {
            Capability::HttpRoutes => "http.routes",
            Capability::DbTables => "db.tables",
            Capability::Jobs => "jobs",
            Capability::Events => "events",
            Capability::Policies => "policies",
            Capability::CliCommands => "cli.commands",
            Capability::Unknown(raw) => raw,
        }
    }
}

impl fmt::Display for Capability {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The type of a configuration value.
///
/// Like [`Capability`], an unrecognised type is preserved rather than
/// rejected during deserialization, so the validator can report it as
/// `config.type.enum`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigType {
    /// Text value.
    String,
    /// Whole number.
    Integer,
    /// Fractional number.
    Number,
    /// Boolean flag.
    Boolean,
    /// List value.
    Array,
    /// Mapping value.
    Object,
    /// A type the platform does not recognise.
    Unknown(String),
}

impl ConfigType {
    /// Whether the platform recognises this type.
    pub fn is_known(&self) -> bool {
        !matches!(self, ConfigType::Unknown(_))
    }

    /// The wire representation of the type.
    pub fn as_str(&self) -> &str {
        match self {
            ConfigType::String => "string",
            ConfigType::Integer => "integer",
            ConfigType::Number => "number",
            ConfigType::Boolean => "boolean",
            ConfigType::Array => "array",
            ConfigType::Object => "object",
            ConfigType::Unknown(raw) => raw,
        }
    }
}

impl Serialize for ConfigType {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(match self {
            ConfigType::String => "string",
            ConfigType::Integer => "integer",
            ConfigType::Number => "number",
            ConfigType::Boolean => "boolean",
            ConfigType::Array => "array",
            ConfigType::Object => "object",
            ConfigType::Unknown(raw) => raw,
        })
    }
}

impl<'de> Deserialize<'de> for ConfigType {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Ok(match raw.as_str() {
            "string" => ConfigType::String,
            "integer" => ConfigType::Integer,
            "number" => ConfigType::Number,
            "boolean" => ConfigType::Boolean,
            "array" => ConfigType::Array,
            "object" => ConfigType::Object,
            other => ConfigType::Unknown(other.to_owned()),
        })
    }
}

/// A configuration key a module reads.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigKey {
    /// Environment-style key, upper snake case.
    pub key: String,
    /// Expected value type.
    #[serde(rename = "type")]
    pub config_type: ConfigType,
    /// Value used when the key is absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
    /// Whether the module refuses to start without this key.
    #[serde(default)]
    pub required: bool,
    /// Human-readable description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When true the value is read from the secret store and never logged.
    #[serde(default)]
    pub secret: bool,
}

/// The availability objective of a module.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SloAvailability {
    /// Fraction of requests that must succeed.
    pub target: f64,
    /// Rolling evaluation window.
    #[serde(default = "default_window")]
    pub window: String,
}

fn default_window() -> String {
    "30d".to_owned()
}

/// Deserialize any YAML scalar into its textual form.
fn deserialize_scalar_as_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<String, D::Error> {
    let value = serde_norway::Value::deserialize(deserializer)?;
    Ok(match value {
        serde_norway::Value::String(text) => text,
        // An integral float keeps one decimal place, so the version
        // format check agrees with the other runtimes.
        serde_norway::Value::Number(number) => {
            if let Some(float) = number.as_f64() {
                if float.fract() == 0.0 {
                    format!("{float:.1}")
                } else {
                    number.to_string()
                }
            } else {
                number.to_string()
            }
        }
        serde_norway::Value::Bool(flag) => flag.to_string(),
        serde_norway::Value::Null => String::new(),
        other => serde_norway::to_string(&other).unwrap_or_default(),
    })
}

/// The latency objective of a module.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SloLatency {
    /// Fraction of requests that must complete within the threshold.
    pub target: f64,
    /// Threshold in milliseconds.
    pub threshold_ms: i64,
}

/// The set of objectives a module is held to.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Slo {
    /// Availability objective.
    pub availability: SloAvailability,
    /// Latency objective.
    pub latency: SloLatency,
}

/// An HTTP route a module contributes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Route {
    /// Lower-case HTTP method.
    pub method: String,
    /// Absolute path, beginning with a slash.
    pub path: String,
    /// Stable operation identifier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    /// Whether the route requires an authenticated principal.
    #[serde(default = "default_true")]
    pub auth: bool,
    /// Scopes the caller must hold.
    #[serde(default)]
    pub scopes: Vec<String>,
}

fn default_true() -> bool {
    true
}

/// A table a module owns.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Table {
    /// Table name, lower snake case.
    pub name: String,
    /// Human-readable description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// A background job a module schedules.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    /// Job name, lower kebab-case.
    pub name: String,
    /// Cron expression. Optional so the validator can report its absence.
    #[serde(default)]
    pub schedule: String,
    /// Human-readable description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// An event type a module publishes or subscribes to.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    /// Dotted event name.
    pub name: String,
    /// Whether the module publishes this event.
    #[serde(default)]
    pub publishes: bool,
    /// Whether the module subscribes to this event.
    #[serde(default)]
    pub subscribes: bool,
    /// Human-readable description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// A module maintainer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Maintainer {
    /// Maintainer name.
    pub name: String,
    /// Maintainer email address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

/// The declarative contract of a module.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    /// Stable, unique identifier.
    pub id: String,
    /// Semantic version of the module.
    ///
    /// Accepts a YAML scalar of any type; a number such as `1.0` is
    /// coerced to its textual form so the format check, not the type,
    /// decides the outcome.
    #[serde(deserialize_with = "deserialize_scalar_as_string")]
    pub version: String,
    /// Compatible platform version range.
    pub platform: String,
    /// Capabilities this module contributes.
    pub provides: Vec<Capability>,
    /// Ids of modules that must be registered first.
    #[serde(default)]
    pub requires: Vec<String>,
    /// Human-readable description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Module maintainers.
    #[serde(default)]
    pub maintainers: Vec<Maintainer>,
    /// Configuration keys the module reads.
    #[serde(default)]
    pub config: Vec<ConfigKey>,
    /// Objectives this module is held to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slo: Option<Slo>,
    /// HTTP routes the module contributes.
    #[serde(default)]
    pub routes: Vec<Route>,
    /// Tables the module owns.
    #[serde(default)]
    pub tables: Vec<Table>,
    /// Background jobs the module schedules.
    #[serde(default)]
    pub jobs: Vec<Job>,
    /// Event types the module publishes or subscribes to.
    #[serde(default)]
    pub events: Vec<Event>,
}

/// A single problem found in a manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    /// Dotted path to the offending field.
    pub path: String,
    /// What went wrong.
    pub message: String,
    /// Machine-readable rule identifier.
    pub rule: String,
}

impl fmt::Display for Issue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = if self.path.is_empty() {
            "(root)"
        } else {
            &self.path
        };
        write!(f, "  - {path}: {} [{}]", self.message, self.rule)
    }
}

/// Errors produced while parsing or validating a manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestError {
    /// The document could not be parsed as YAML.
    Parse(String),
    /// The document was parsed but failed validation.
    Invalid(Vec<Issue>),
}

impl fmt::Display for ManifestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ManifestError::Parse(message) => write!(f, "manifest is not valid YAML: {message}"),
            ManifestError::Invalid(issues) => {
                write!(f, "manifest validation failed:")?;
                for issue in issues {
                    write!(f, "\n{issue}")?;
                }
                Ok(())
            }
        }
    }
}

impl std::error::Error for ManifestError {}

fn is_kebab_case(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let mut segments = value.split('-');
    let Some(first) = segments.next() else {
        return false;
    };
    if !first.chars().next().is_some_and(|c| c.is_ascii_lowercase()) {
        return false;
    }
    if !first
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        return false;
    }
    for segment in segments {
        if segment.is_empty()
            || !segment
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        {
            return false;
        }
    }
    true
}

fn is_snake_case(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let mut chars = value.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_lowercase()) {
        return false;
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

fn is_upper_snake_case(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let mut chars = value.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_uppercase()) {
        return false;
    }
    chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

fn is_semantic_version(value: &str) -> bool {
    let core = value.split('-').next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

fn is_event_name(value: &str) -> bool {
    // Segments may be kebab-case, because a module id may be.
    let segments: Vec<&str> = value.split('.').collect();
    segments.len() >= 2 && segments.iter().all(|segment| is_kebab_case(segment))
}

fn is_window(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(last) = chars.next_back() else {
        return false;
    };
    if !matches!(last, 's' | 'm' | 'h' | 'd' | 'w' | 'y') {
        return false;
    }
    let digits: String = chars.collect();
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
}

const METHODS: [&str; 5] = ["get", "post", "put", "patch", "delete"];

impl Manifest {
    /// Check the manifest and return every problem found.
    pub fn validate(&self) -> Vec<Issue> {
        let mut issues = Vec::new();

        if self.id.is_empty() {
            issues.push(Issue {
                path: "id".into(),
                message: "id is required".into(),
                rule: "id.required".into(),
            });
        } else if !is_kebab_case(&self.id) {
            issues.push(Issue {
                path: "id".into(),
                message: format!("id \"{}\" must be lower kebab-case", self.id),
                rule: "id.format".into(),
            });
        }

        // A YAML scalar such as `1.0` parses as a number; coerce it so the
        // format check, not the type, decides the outcome.
        let version = if self.version.trim().parse::<f64>().is_ok() {
            self.version.trim().to_owned()
        } else {
            self.version.clone()
        };

        if version.is_empty() {
            issues.push(Issue {
                path: "version".into(),
                message: "version is required".into(),
                rule: "version.required".into(),
            });
        } else if !is_semantic_version(&version) {
            issues.push(Issue {
                path: "version".into(),
                message: format!(
                    "version \"{}\" must be semantic (major.minor.patch)",
                    version
                ),
                rule: "version.format".into(),
            });
        }

        if self.platform.is_empty() {
            issues.push(Issue {
                path: "platform".into(),
                message: "platform is required".into(),
                rule: "platform.required".into(),
            });
        }

        if self.provides.is_empty() {
            issues.push(Issue {
                path: "provides".into(),
                message: "provides must list at least one capability".into(),
                rule: "provides.minItems".into(),
            });
        }
        let mut seen_provides = BTreeSet::new();
        for (index, capability) in self.provides.iter().enumerate() {
            if !capability.is_known() {
                issues.push(Issue {
                    path: format!("provides[{index}]"),
                    message: format!("unknown capability \"{capability}\""),
                    rule: "provides.enum".into(),
                });
                continue;
            }
            if !seen_provides.insert(capability.clone()) {
                issues.push(Issue {
                    path: format!("provides[{index}]"),
                    message: format!("duplicate capability \"{capability}\""),
                    rule: "provides.uniqueItems".into(),
                });
            }
        }

        let mut seen_requires = BTreeSet::new();
        for (index, dependency) in self.requires.iter().enumerate() {
            if !is_kebab_case(dependency) {
                issues.push(Issue {
                    path: format!("requires[{index}]"),
                    message: format!("dependency \"{dependency}\" must be lower kebab-case"),
                    rule: "requires.format".into(),
                });
                continue;
            }
            if !seen_requires.insert(dependency) {
                issues.push(Issue {
                    path: format!("requires[{index}]"),
                    message: format!("duplicate dependency \"{dependency}\""),
                    rule: "requires.uniqueItems".into(),
                });
            }
        }
        if seen_requires.contains(&self.id) {
            issues.push(Issue {
                path: "requires".into(),
                message: format!("module \"{}\" cannot require itself", self.id),
                rule: "requires.selfReference".into(),
            });
        }

        let mut seen_config = BTreeSet::new();
        for (index, entry) in self.config.iter().enumerate() {
            let path = format!("config[{index}]");
            if !is_upper_snake_case(&entry.key) {
                issues.push(Issue {
                    path: format!("{path}.key"),
                    message: format!("config key \"{}\" must be upper snake case", entry.key),
                    rule: "config.key.format".into(),
                });
            } else if !seen_config.insert(entry.key.clone()) {
                issues.push(Issue {
                    path: format!("{path}.key"),
                    message: format!("duplicate config key \"{}\"", entry.key),
                    rule: "config.key.uniqueItems".into(),
                });
            }
        }

        if let Some(slo) = &self.slo {
            if !(0.9..=1.0).contains(&slo.availability.target) {
                issues.push(Issue {
                    path: "slo.availability.target".into(),
                    message: "availability target must be between 0.9 and 1".into(),
                    rule: "slo.availability.range".into(),
                });
            }
            if !is_window(&slo.availability.window) {
                issues.push(Issue {
                    path: "slo.availability.window".into(),
                    message: format!(
                        "availability window \"{}\" must look like 30d",
                        slo.availability.window
                    ),
                    rule: "slo.availability.window.format".into(),
                });
            }
            if !(0.5..=1.0).contains(&slo.latency.target) {
                issues.push(Issue {
                    path: "slo.latency.target".into(),
                    message: "latency target must be between 0.5 and 1".into(),
                    rule: "slo.latency.range".into(),
                });
            }
            if slo.latency.threshold_ms < 1 {
                issues.push(Issue {
                    path: "slo.latency.threshold_ms".into(),
                    message: "latency threshold_ms must be a positive integer".into(),
                    rule: "slo.latency.threshold".into(),
                });
            }
        }

        let mut seen_routes = BTreeSet::new();
        for (index, route) in self.routes.iter().enumerate() {
            let path = format!("routes[{index}]");
            if !METHODS.contains(&route.method.as_str()) {
                issues.push(Issue {
                    path: format!("{path}.method"),
                    message: format!("unknown method \"{}\"", route.method),
                    rule: "routes.method.enum".into(),
                });
            }
            if !route.path.starts_with('/') {
                issues.push(Issue {
                    path: format!("{path}.path"),
                    message: "path must start with a slash".into(),
                    rule: "routes.path".into(),
                });
            }
            let signature = format!("{} {}", route.method.to_uppercase(), route.path);
            if !seen_routes.insert(signature.clone()) {
                issues.push(Issue {
                    path,
                    message: format!("duplicate route \"{signature}\""),
                    rule: "routes.uniqueItems".into(),
                });
            }
        }

        let mut seen_tables = BTreeSet::new();
        for (index, table) in self.tables.iter().enumerate() {
            let path = format!("tables[{index}]");
            if !is_snake_case(&table.name) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!("table name \"{}\" must be lower snake case", table.name),
                    rule: "tables.name.format".into(),
                });
            } else if !seen_tables.insert(table.name.clone()) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!("duplicate table \"{}\"", table.name),
                    rule: "tables.name.uniqueItems".into(),
                });
            }
        }

        let mut seen_jobs = BTreeSet::new();
        for (index, job) in self.jobs.iter().enumerate() {
            let path = format!("jobs[{index}]");
            if !is_kebab_case(&job.name) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!("job name \"{}\" must be lower kebab-case", job.name),
                    rule: "jobs.name.format".into(),
                });
            } else if !seen_jobs.insert(job.name.clone()) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!("duplicate job \"{}\"", job.name),
                    rule: "jobs.name.uniqueItems".into(),
                });
            }
            if job.schedule.is_empty() {
                issues.push(Issue {
                    path: format!("{path}.schedule"),
                    message: "schedule is required".into(),
                    rule: "jobs.schedule.required".into(),
                });
            }
        }

        let mut seen_events = BTreeSet::new();
        for (index, event) in self.events.iter().enumerate() {
            let path = format!("events[{index}]");
            if !is_event_name(&event.name) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!(
                        "event name \"{}\" must be dotted lower case, e.g. users.created",
                        event.name
                    ),
                    rule: "events.name.format".into(),
                });
            } else if !seen_events.insert(event.name.clone()) {
                issues.push(Issue {
                    path: format!("{path}.name"),
                    message: format!("duplicate event \"{}\"", event.name),
                    rule: "events.name.uniqueItems".into(),
                });
            }
        }

        issues
    }
}

/// Parse and validate a YAML manifest.
pub fn parse_manifest(source: &str) -> Result<Manifest, ManifestError> {
    let manifest: Manifest =
        serde_norway::from_str(source).map_err(|error| ManifestError::Parse(error.to_string()))?;

    let issues = manifest.validate();
    if !issues.is_empty() {
        return Err(ManifestError::Invalid(issues));
    }

    Ok(manifest)
}

/// A map of configuration values, keyed by config key.
pub type ConfigMap = BTreeMap<String, serde_json::Value>;

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> Manifest {
        Manifest {
            id: "users".into(),
            version: "1.0.0".into(),
            platform: ">=0.1.0".into(),
            provides: vec![Capability::HttpRoutes],
            requires: vec![],
            description: None,
            maintainers: vec![],
            config: vec![],
            slo: None,
            routes: vec![],
            tables: vec![],
            jobs: vec![],
            events: vec![],
        }
    }

    #[test]
    fn accepts_minimal_manifest() {
        assert!(manifest().validate().is_empty());
    }

    #[test]
    fn rejects_non_kebab_case_id() {
        let mut subject = manifest();
        subject.id = "Users_Module".into();

        let issues = subject.validate();
        assert_eq!(issues[0].rule, "id.format");
    }

    #[test]
    fn rejects_self_dependency() {
        let mut subject = manifest();
        subject.requires = vec!["users".into()];

        let issues = subject.validate();
        assert!(
            issues
                .iter()
                .any(|issue| issue.rule == "requires.selfReference")
        );
    }

    #[test]
    fn rejects_duplicate_route() {
        let mut subject = manifest();
        subject.routes = vec![
            Route {
                method: "get".into(),
                path: "/v1/users".into(),
                operation_id: None,
                auth: true,
                scopes: vec![],
            },
            Route {
                method: "get".into(),
                path: "/v1/users".into(),
                operation_id: None,
                auth: true,
                scopes: vec![],
            },
        ];

        let issues = subject.validate();
        assert!(
            issues
                .iter()
                .any(|issue| issue.rule == "routes.uniqueItems")
        );
    }

    #[test]
    fn parses_yaml_manifest() {
        let subject = parse_manifest(
            r#"
id: users
version: 1.0.0
platform: ">=0.1.0"
provides:
  - http.routes
routes:
  - method: get
    path: /v1/users
"#,
        )
        .expect("manifest should parse");

        assert_eq!(subject.id, "users");
        assert_eq!(subject.provides, vec![Capability::HttpRoutes]);
        assert_eq!(subject.routes.len(), 1);
        assert!(subject.routes[0].auth);
    }

    #[test]
    fn rejects_invalid_manifest() {
        // The document parses as YAML but breaks the manifest rules, so the
        // failure is a validation failure rather than a parse failure.
        let error = parse_manifest(
            r#"
id: Bad_Id
version: 1.0.0
platform: ">=0.1.0"
provides:
  - http.routes
"#,
        )
        .expect_err("should fail");
        assert!(matches!(error, ManifestError::Invalid(_)));
    }

    #[test]
    fn rejects_malformed_yaml() {
        let error = parse_manifest("id: [unclosed").expect_err("should fail");
        assert!(matches!(error, ManifestError::Parse(_)));
    }
}

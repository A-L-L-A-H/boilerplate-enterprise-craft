//! The module registry for Rust services.
//!
//! Modules are registered in any order; the registry resolves the load
//! order from the `requires` field so a module is always initialised
//! after everything it depends on.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde_json::Value;

use crate::module::{ConfigMap, Manifest};

/// A request handled by a module.
///
/// The shape is deliberately framework-neutral: the HTTP runtime adapts
/// whatever framework it uses into this structure.
#[derive(Debug, Clone)]
pub struct Request {
    /// HTTP method, upper case.
    pub method: String,
    /// Path with the module prefix already stripped.
    pub path: String,
    /// Parsed query parameters.
    pub query: BTreeMap<String, Vec<String>>,
    /// Parsed request body.
    pub body: Option<Value>,
    /// Request headers, lower-cased keys.
    pub headers: BTreeMap<String, String>,
    /// The authenticated principal, when the route requires one.
    pub principal: Option<Principal>,
}

/// The authenticated caller.
#[derive(Debug, Clone)]
pub struct Principal {
    /// Subject identifier from the token.
    pub subject: String,
    /// Roles held by the principal.
    pub roles: Vec<String>,
    /// Scopes granted to the principal.
    pub scopes: Vec<String>,
    /// Tenant the principal operates in.
    pub tenant: Option<String>,
}

/// A response produced by a module.
#[derive(Debug, Clone)]
pub struct Response {
    /// HTTP status code.
    pub status: u16,
    /// Response headers.
    pub headers: BTreeMap<String, String>,
    /// Response body.
    pub body: Option<Value>,
}

/// The context a module receives when it is registered.
#[derive(Debug, Clone)]
pub struct ModuleContext {
    /// The module's own manifest.
    pub manifest: Manifest,
    /// The id of the module that registered this one.
    pub module_id: String,
    /// Configuration values resolved from the environment.
    pub config: ConfigMap,
}

/// A module definition.
pub struct Definition {
    /// The module's manifest.
    pub manifest: Manifest,
    /// HTTP routes, keyed by path relative to the module prefix.
    pub routes: BTreeMap<String, Box<dyn Handler>>,
    /// Tables the module owns, keyed by table name.
    pub tables: BTreeMap<String, Value>,
    /// Background jobs the module schedules.
    pub jobs: BTreeMap<String, Box<dyn JobHandler>>,
    /// Event handlers, keyed by event name.
    pub events: BTreeMap<String, Box<dyn EventHandler>>,
}

impl std::fmt::Debug for Definition {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Definition")
            .field("manifest", &self.manifest)
            .field("routes", &self.routes.keys().collect::<Vec<_>>())
            .field("tables", &self.tables.keys().collect::<Vec<_>>())
            .field("jobs", &self.jobs.keys().collect::<Vec<_>>())
            .field("events", &self.events.keys().collect::<Vec<_>>())
            .finish()
    }
}

impl Definition {
    /// Build an empty definition for a manifest.
    pub fn new(manifest: Manifest) -> Self {
        Self {
            manifest,
            routes: BTreeMap::new(),
            tables: BTreeMap::new(),
            jobs: BTreeMap::new(),
            events: BTreeMap::new(),
        }
    }
}

/// Handles a module request.
pub trait Handler: Send + Sync {
    /// Handle a request and produce a response.
    fn handle(&self, request: Request) -> Response;
}

/// Runs a background job.
pub trait JobHandler: Send + Sync {
    /// Execute the job.
    fn run(&self, context: &ModuleContext);
}

/// Handles a published event.
pub trait EventHandler: Send + Sync {
    /// Handle the event.
    fn handle(&self, payload: &Value, context: &ModuleContext);
}

/// A module that has been registered.
pub struct Registered {
    /// The module's manifest.
    pub manifest: Manifest,
    /// The module's routes.
    pub routes: BTreeMap<String, Box<dyn Handler>>,
    /// The module's tables.
    pub tables: BTreeMap<String, Value>,
    /// The context handed to the module.
    pub context: ModuleContext,
}

impl std::fmt::Debug for Registered {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Registered")
            .field("manifest", &self.manifest)
            .field("routes", &self.routes.keys().collect::<Vec<_>>())
            .field("tables", &self.tables.keys().collect::<Vec<_>>())
            .finish()
    }
}

/// Errors produced by the registry.
#[derive(Debug)]
pub enum RegistryError {
    /// A module id was registered twice.
    DuplicateId(String),
    /// A module's manifest failed validation.
    InvalidManifest {
        /// The module id.
        id: String,
        /// The validation issues.
        issues: Vec<crate::module::Issue>,
    },
    /// A dependency was not registered.
    MissingDependency(Vec<String>),
    /// The dependency graph contains a cycle.
    DependencyCycle(Vec<String>),
    /// Two modules declared the same table.
    DuplicateTable(String),
}

impl fmt::Display for RegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RegistryError::DuplicateId(id) => write!(f, "module \"{id}\" is already registered"),
            RegistryError::InvalidManifest { id, issues } => {
                write!(f, "module \"{id}\" has an invalid manifest:")?;
                for issue in issues {
                    write!(f, "\n{issue}")?;
                }
                Ok(())
            }
            RegistryError::MissingDependency(missing) => {
                write!(f, "unresolved module dependencies:")?;
                for entry in missing {
                    write!(f, "\n  {entry}")?;
                }
                Ok(())
            }
            RegistryError::DependencyCycle(cycle) => {
                write!(
                    f,
                    "module dependency cycle detected: {}",
                    cycle.join(" -> ")
                )
            }
            RegistryError::DuplicateTable(name) => {
                write!(f, "table \"{name}\" is declared more than once")
            }
        }
    }
}

impl std::error::Error for RegistryError {}

/// Holds the modules of a service.
#[derive(Default)]
pub struct Registry {
    modules: BTreeMap<String, Registered>,
}

impl Registry {
    /// Build an empty registry.
    pub fn new() -> Self {
        Self::default()
    }

    /// Add a module to the registry.
    pub fn register(&mut self, definition: Definition) -> Result<(), RegistryError> {
        let id = definition.manifest.id.clone();

        if self.modules.contains_key(&id) {
            return Err(RegistryError::DuplicateId(id));
        }

        let issues = definition.manifest.validate();
        if !issues.is_empty() {
            return Err(RegistryError::InvalidManifest { id, issues });
        }

        let context = ModuleContext {
            manifest: definition.manifest.clone(),
            module_id: id.clone(),
            config: ConfigMap::new(),
        };

        self.modules.insert(
            id,
            Registered {
                manifest: definition.manifest,
                routes: definition.routes,
                tables: definition.tables,
                context,
            },
        );

        Ok(())
    }

    /// Return the modules in dependency order.
    pub fn resolve_order(&self) -> Result<Vec<&Registered>, RegistryError> {
        let mut missing = Vec::new();
        for registered in self.modules.values() {
            for dependency in &registered.manifest.requires {
                if !self.modules.contains_key(dependency) {
                    missing.push(format!(
                        "{} requires \"{dependency}\" which is not registered",
                        registered.manifest.id
                    ));
                }
            }
        }
        if !missing.is_empty() {
            return Err(RegistryError::MissingDependency(missing));
        }

        let mut ordered: Vec<&Registered> = Vec::with_capacity(self.modules.len());
        let mut state: BTreeMap<String, u8> = BTreeMap::new();
        let mut stack: Vec<String> = Vec::new();

        fn visit<'a>(
            id: &str,
            modules: &'a BTreeMap<String, Registered>,
            state: &mut BTreeMap<String, u8>,
            stack: &mut Vec<String>,
            ordered: &mut Vec<&'a Registered>,
        ) -> Result<(), RegistryError> {
            match state.get(id) {
                Some(2) => return Ok(()),
                Some(1) => {
                    let start = stack.iter().position(|entry| entry == id).unwrap_or(0);
                    let mut cycle: Vec<String> = stack[start..].to_vec();
                    cycle.push(id.to_owned());
                    return Err(RegistryError::DependencyCycle(cycle));
                }
                _ => {}
            }

            state.insert(id.to_owned(), 1);
            stack.push(id.to_owned());

            let registered = modules.get(id).expect("module exists");
            for dependency in &registered.manifest.requires {
                visit(dependency, modules, state, stack, ordered)?;
            }

            stack.pop();
            state.insert(id.to_owned(), 2);
            ordered.push(registered);

            Ok(())
        }

        for id in self.modules.keys() {
            visit(id, &self.modules, &mut state, &mut stack, &mut ordered)?;
        }

        Ok(ordered)
    }

    /// Return a registered module by id.
    pub fn get(&self, id: &str) -> Option<&Registered> {
        self.modules.get(id)
    }

    /// Find the handler for a request path.
    ///
    /// The longest matching prefix wins, so a module can expose a
    /// specific route alongside a catch-all.
    pub fn match_route(&self, path: &str) -> Option<(&dyn Handler, &Registered)> {
        let mut best: Option<(&dyn Handler, &Registered, usize)> = None;

        for registered in self.modules.values() {
            let prefix = format!("/{}", registered.manifest.id);
            if !path.starts_with(&prefix) {
                continue;
            }

            for (route_path, handler) in &registered.routes {
                let full_path = if route_path == "/" {
                    prefix.clone()
                } else {
                    format!("{prefix}{route_path}")
                };

                let matches = full_path == path
                    || (path.starts_with(&format!("{full_path}/")) && full_path != "/");
                if !matches {
                    continue;
                }

                if best.is_none_or(|(_, _, length)| full_path.len() > length) {
                    best = Some((handler.as_ref(), registered, full_path.len()));
                }
            }
        }

        best.map(|(handler, registered, _)| (handler, registered))
    }

    /// Collect every table declaration, keyed by table name.
    pub fn tables(&self) -> Result<BTreeMap<String, Value>, RegistryError> {
        let mut tables = BTreeMap::new();
        for registered in self.resolve_order()? {
            for (name, schema) in &registered.tables {
                if tables.insert(name.clone(), schema.clone()).is_some() {
                    return Err(RegistryError::DuplicateTable(name.clone()));
                }
            }
        }
        Ok(tables)
    }

    /// Collect the module ids, in dependency order.
    pub fn ids(&self) -> Result<Vec<String>, RegistryError> {
        Ok(self
            .resolve_order()?
            .iter()
            .map(|registered| registered.manifest.id.clone())
            .collect())
    }

    /// Collect the unique dependencies across all registered modules.
    pub fn dependency_edges(&self) -> BTreeSet<(String, String)> {
        let mut edges = BTreeSet::new();
        for registered in self.modules.values() {
            for dependency in &registered.manifest.requires {
                edges.insert((registered.manifest.id.clone(), dependency.clone()));
            }
        }
        edges
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::module::Capability;

    fn manifest(id: &str, requires: &[&str]) -> Manifest {
        Manifest {
            id: id.to_owned(),
            version: "1.0.0".to_owned(),
            platform: ">=0.1.0".to_owned(),
            provides: vec![Capability::HttpRoutes],
            requires: requires.iter().map(|entry| (*entry).to_owned()).collect(),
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

    struct Echo;

    impl Handler for Echo {
        fn handle(&self, _request: Request) -> Response {
            Response {
                status: 200,
                headers: BTreeMap::new(),
                body: None,
            }
        }
    }

    #[test]
    fn resolves_dependency_order() {
        let mut registry = Registry::new();
        registry
            .register(Definition::new(manifest("c", &["b"])))
            .expect("register c");
        registry
            .register(Definition::new(manifest("b", &["a"])))
            .expect("register b");
        registry
            .register(Definition::new(manifest("a", &[])))
            .expect("register a");

        let ids = registry.ids().expect("resolve order");
        assert_eq!(ids, vec!["a", "b", "c"]);
    }

    #[test]
    fn detects_dependency_cycle() {
        let mut registry = Registry::new();
        registry
            .register(Definition::new(manifest("a", &["b"])))
            .expect("register a");
        registry
            .register(Definition::new(manifest("b", &["a"])))
            .expect("register b");

        let error = registry.resolve_order().expect_err("should fail");
        assert!(matches!(error, RegistryError::DependencyCycle(_)));
    }

    #[test]
    fn reports_missing_dependency() {
        let mut registry = Registry::new();
        registry
            .register(Definition::new(manifest("a", &["missing"])))
            .expect("register a");

        let error = registry.resolve_order().expect_err("should fail");
        assert!(matches!(error, RegistryError::MissingDependency(_)));
    }

    #[test]
    fn rejects_duplicate_id() {
        let mut registry = Registry::new();
        registry
            .register(Definition::new(manifest("users", &[])))
            .expect("register users");

        let error = registry
            .register(Definition::new(manifest("users", &[])))
            .expect_err("should fail");
        assert!(matches!(error, RegistryError::DuplicateId(_)));
    }

    #[test]
    fn rejects_invalid_manifest() {
        let mut registry = Registry::new();
        let mut broken = manifest("Bad_Id", &[]);
        broken.version = "1.0".to_owned();

        let error = registry
            .register(Definition::new(broken))
            .expect_err("should fail");
        assert!(matches!(error, RegistryError::InvalidManifest { .. }));
    }

    #[test]
    fn matches_longest_route() {
        struct Specific;
        impl Handler for Specific {
            fn handle(&self, _request: Request) -> Response {
                Response {
                    status: 200,
                    headers: BTreeMap::new(),
                    body: Some(serde_json::json!("specific")),
                }
            }
        }

        let mut registry = Registry::new();
        let mut definition = Definition::new(manifest("users", &[]));
        definition.routes.insert("/".to_owned(), Box::new(Echo));
        definition
            .routes
            .insert("/42".to_owned(), Box::new(Specific));
        registry.register(definition).expect("register users");

        let (handler, registered) = registry.match_route("/users/42").expect("match");
        assert_eq!(registered.manifest.id, "users");

        let response = handler.handle(Request {
            method: "GET".to_owned(),
            path: "/42".to_owned(),
            query: BTreeMap::new(),
            body: None,
            headers: BTreeMap::new(),
            principal: None,
        });
        assert_eq!(response.body, Some(serde_json::json!("specific")));
    }

    #[test]
    fn rejects_duplicate_table() {
        let mut registry = Registry::new();

        let mut first = Definition::new(manifest("a", &[]));
        first
            .tables
            .insert("shared".to_owned(), serde_json::json!({"kind": "table"}));
        registry.register(first).expect("register a");

        let mut second = Definition::new(manifest("b", &[]));
        second
            .tables
            .insert("shared".to_owned(), serde_json::json!({"kind": "table"}));
        registry.register(second).expect("register b");

        let error = registry.tables().expect_err("should fail");
        assert!(matches!(error, RegistryError::DuplicateTable(_)));
    }
}

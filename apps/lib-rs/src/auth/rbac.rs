//! The role catalogue and the rules that read it.
//!
//! The catalogue itself is loaded in the module root, `src/auth.rs`, from
//! the shared `packages/auth-core/roles.json`. The file is the source of
//! truth, so the four runtimes cannot disagree about which scope a role
//! grants.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Deserializer};

use super::types::{AccessTokenClaims, Principal};

/// The role catalogue, as declared in `roles.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RoleCatalogue {
    /// Every scope the platform knows.
    pub scopes: BTreeMap<String, String>,
    /// Every role, with the scopes it grants.
    pub roles: BTreeMap<String, RoleDefinition>,
    /// The scopes each route requires.
    pub route_scopes: BTreeMap<String, Vec<String>>,
}

/// The scopes a role grants.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct RoleDefinition {
    /// What the role is for.
    #[serde(default)]
    pub description: String,
    /// The scopes the role grants.
    #[serde(default)]
    pub scopes: Vec<String>,
}

/// The catalogue as it is written on disk.
#[derive(Debug, Deserialize)]
pub(crate) struct RoleCatalogueFile {
    /// Every scope the platform knows.
    #[serde(default)]
    pub(crate) scopes: BTreeMap<String, String>,
    /// Every role, with the scopes it grants.
    #[serde(default)]
    pub(crate) roles: BTreeMap<String, RoleDefinition>,
    /// The scopes each route requires.
    ///
    /// The file names the key `routeScopes`, and it holds a `$comment`
    /// entry beside the routes, which is not a route.
    #[serde(
        default,
        rename = "routeScopes",
        deserialize_with = "deserialize_route_scopes"
    )]
    pub(crate) route_scopes: BTreeMap<String, Vec<String>>,
}

/// Read the route scopes of the catalogue.
///
/// The `$comment` entry of the file describes the routes; it is not a
/// route, so it is left out.
fn deserialize_route_scopes<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<String, Vec<String>>, D::Error> {
    let raw = BTreeMap::<String, serde_json::Value>::deserialize(deserializer)?;

    Ok(raw
        .into_iter()
        .filter(|(key, _)| !key.starts_with('$'))
        .filter_map(|(key, value)| match value {
            serde_json::Value::Array(scopes) => Some((
                key,
                scopes
                    .into_iter()
                    .filter_map(|scope| match scope {
                        serde_json::Value::String(scope) => Some(scope),
                        _ => None,
                    })
                    .collect(),
            )),
            _ => None,
        })
        .collect())
}

/// Expand a set of roles into the scopes they grant.
///
/// A role that grants `*` holds every scope the platform knows. The
/// expansion is de-duplicated and sorted, so a caller never has to know
/// which role granted which scope.
///
/// Unknown roles are ignored, exactly as the shared runtime ignores them.
#[must_use]
pub fn scopes_for_roles(roles: &[String], catalogue: &RoleCatalogue) -> Vec<String> {
    let mut scopes = BTreeSet::new();

    for role in roles {
        let Some(definition) = catalogue.roles.get(role) else {
            continue;
        };

        for scope in &definition.scopes {
            if scope == "*" {
                scopes.extend(catalogue.scopes.keys().cloned());
                continue;
            }
            scopes.insert(scope.clone());
        }
    }

    scopes.into_iter().collect()
}

/// Build the principal a token describes.
///
/// The scopes are the union of the scopes on the token and the scopes its
/// roles grant, so a caller can grant a scope either way.
#[must_use]
pub fn principal_from_claims(claims: &AccessTokenClaims, catalogue: &RoleCatalogue) -> Principal {
    let roles = claims.roles.clone().unwrap_or_default();
    let mut scopes = scopes_for_roles(&roles, catalogue);

    if let Some(granted) = &claims.scopes {
        scopes.extend(granted.iter().cloned());
    }
    scopes.sort();
    scopes.dedup();

    Principal {
        subject: claims.sub.clone(),
        email: claims.email.clone(),
        roles,
        scopes,
        tenant: claims.tenant.clone(),
    }
}

/// The scopes a route requires.
///
/// The lookup is by method and path, with the path parameters collapsed, so
/// `/v1/users/{id}` matches a request to `/v1/users/abc`.
#[must_use]
pub fn scopes_for_route(method: &str, path: &str, catalogue: &RoleCatalogue) -> Vec<String> {
    let normalised = normalise_path(path);
    let exact = catalogue
        .route_scopes
        .get(&format!("{} {}", method.to_uppercase(), normalised));
    if let Some(scopes) = exact {
        return scopes.clone();
    }

    // A path with parameters is matched by collapsing the segments, so
    // `/v1/users/abc` resolves to `/v1/users/{id}`.
    let segments = segments_of(&normalised);
    for (key, scopes) in &catalogue.route_scopes {
        let Some(separator) = key.find(' ') else {
            continue;
        };

        let key_method = &key[..separator];
        let key_path = &key[separator + 1..];

        if key_method != method.to_uppercase() {
            continue;
        }

        let key_segments = segments_of(key_path);
        if key_segments.len() != segments.len() {
            continue;
        }

        let matches = key_segments
            .iter()
            .zip(segments.iter())
            .all(|(segment, requested)| segment.starts_with('{') || segment == requested);
        if matches {
            return scopes.clone();
        }
    }

    Vec::new()
}

/// Collapse a request path into the shape the catalogue uses.
///
/// The query string is dropped and the trailing slash is removed, so
/// `/v1/users/?page=2` becomes `/v1/users`.
#[must_use]
pub fn normalise_path(path: &str) -> String {
    let without_query = path.split('?').next().unwrap_or(path);
    let trimmed = without_query.trim_end_matches('/');
    if trimmed.is_empty() {
        return "/".to_owned();
    }
    trimmed.to_owned()
}

/// The segments of a path, without the empty ones.
fn segments_of(path: &str) -> Vec<&str> {
    path.split('/')
        .filter(|segment| !segment.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::roles;

    #[test]
    fn the_superuser_role_expands_to_every_scope() {
        let scopes = scopes_for_roles(&["superuser".to_owned()], roles());

        assert_eq!(scopes.len(), roles().scopes.len());
        assert!(scopes.contains(&"users:write".to_owned()));
        assert!(scopes.contains(&"platform:admin".to_owned()));
    }

    #[test]
    fn a_normal_role_expands_to_its_own_scopes() {
        let scopes = scopes_for_roles(&["viewer".to_owned()], roles());

        assert!(scopes.contains(&"users:read".to_owned()));
        assert!(!scopes.contains(&"users:write".to_owned()));
    }

    #[test]
    fn an_unknown_role_is_ignored() {
        assert!(scopes_for_roles(&["does-not-exist".to_owned()], roles()).is_empty());
    }

    #[test]
    fn the_scopes_of_several_roles_are_united() {
        let scopes = scopes_for_roles(&["viewer".to_owned(), "operator".to_owned()], roles());

        assert!(scopes.contains(&"users:read".to_owned()));
        assert!(scopes.contains(&"jobs:write".to_owned()));
    }

    #[test]
    fn the_scopes_are_sorted_and_de_duplicated() {
        let scopes = scopes_for_roles(&["viewer".to_owned(), "viewer".to_owned()], roles());

        assert_eq!(scopes.len(), scopes.iter().collect::<BTreeSet<_>>().len());
        let mut sorted = scopes.clone();
        sorted.sort();
        assert_eq!(scopes, sorted);
    }

    #[test]
    fn a_principal_is_built_from_the_claims() {
        let principal = principal_from_claims(
            &AccessTokenClaims {
                sub: "user-1".to_owned(),
                email: Some("ada@example.com".to_owned()),
                roles: Some(vec!["viewer".to_owned()]),
                ..AccessTokenClaims::default()
            },
            roles(),
        );

        assert_eq!(principal.subject, "user-1");
        assert_eq!(principal.email.as_deref(), Some("ada@example.com"));
        assert_eq!(principal.roles, vec!["viewer".to_owned()]);
        assert!(principal.scopes.contains(&"users:read".to_owned()));
    }

    #[test]
    fn the_token_scopes_and_the_role_scopes_are_united() {
        let principal = principal_from_claims(
            &AccessTokenClaims {
                sub: "user-1".to_owned(),
                roles: Some(vec!["viewer".to_owned()]),
                scopes: Some(vec!["custom:scope".to_owned()]),
                ..AccessTokenClaims::default()
            },
            roles(),
        );

        assert!(principal.scopes.contains(&"custom:scope".to_owned()));
        assert!(principal.scopes.contains(&"users:read".to_owned()));
    }

    #[test]
    fn a_token_without_roles_holds_no_scopes() {
        let principal = principal_from_claims(
            &AccessTokenClaims {
                sub: "user-1".to_owned(),
                ..AccessTokenClaims::default()
            },
            roles(),
        );

        assert!(principal.roles.is_empty());
        assert!(principal.scopes.is_empty());
    }

    #[test]
    fn the_scopes_of_an_exact_route_are_found() {
        assert_eq!(
            scopes_for_route("GET", "/v1/users", roles()),
            vec!["users:read"]
        );
        assert_eq!(
            scopes_for_route("POST", "/v1/users", roles()),
            vec!["users:write"]
        );
    }

    #[test]
    fn the_scopes_of_a_route_with_a_parameter_are_found() {
        assert_eq!(
            scopes_for_route("GET", "/v1/users/abc", roles()),
            vec!["users:read"]
        );
        assert_eq!(
            scopes_for_route("DELETE", "/v1/users/abc", roles()),
            vec!["users:delete"]
        );
    }

    #[test]
    fn a_route_with_a_trailing_slash_is_found() {
        assert_eq!(
            scopes_for_route("GET", "/v1/users/", roles()),
            vec!["users:read"]
        );
    }

    #[test]
    fn a_route_the_catalogue_does_not_describe_holds_no_scopes() {
        assert!(scopes_for_route("GET", "/v1/unknown", roles()).is_empty());
    }

    #[test]
    fn the_login_route_is_open() {
        assert!(scopes_for_route("POST", "/v1/auth/login", roles()).is_empty());
    }

    #[test]
    fn the_path_is_normalised() {
        assert_eq!(normalise_path("/v1/users?page=2"), "/v1/users");
        assert_eq!(normalise_path("/v1/users/"), "/v1/users");
        assert_eq!(normalise_path("/"), "/");
    }
}

"""Role-based access control.

The rules mirror ``packages/auth-core/src/rbac.ts``. The role catalogue is
the source of truth, so the runtimes cannot disagree about which scope a
role grants.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from importlib import resources
from pathlib import Path
from typing import Any

from craft_worker.auth.types import Principal

__all__ = [
    "ROLES",
    "RoleCatalogue",
    "RoleDefinition",
    "has_all_scopes",
    "has_role",
    "has_scope",
    "load_role_catalogue",
    "normalise_path",
    "principal_from_claims",
    "scopes_for_roles",
    "scopes_for_route",
]


@dataclass(frozen=True, slots=True)
class RoleDefinition:
    """One role and the scopes it grants."""

    description: str
    scopes: list[str]


@dataclass(frozen=True, slots=True)
class RoleCatalogue:
    """The role catalogue, as declared in ``roles.json``."""

    scopes: dict[str, str]
    roles: dict[str, RoleDefinition]
    route_scopes: dict[str, list[str]]


def _catalogue_from_payload(payload: Mapping[str, Any]) -> RoleCatalogue:
    """Build a catalogue from the parsed ``roles.json`` payload.

    Args:
        payload: The parsed catalogue.

    Returns:
        The catalogue.
    """
    roles = {
        name: RoleDefinition(
            description=str(definition.get("description", "")),
            scopes=[str(scope) for scope in definition.get("scopes", [])],
        )
        for name, definition in payload.get("roles", {}).items()
    }
    route_scopes = {
        key: [str(scope) for scope in scopes]
        for key, scopes in payload.get("routeScopes", {}).items()
    }
    scopes = {
        str(name): str(description) for name, description in payload.get("scopes", {}).items()
    }
    return RoleCatalogue(scopes=scopes, roles=roles, route_scopes=route_scopes)


def catalogue_path() -> Path:
    """The path of the role catalogue shipped inside the package.

    The catalogue is packaged with the worker so a deployed service
    carries its own copy of the contract and never depends on the
    monorepo layout.

    Returns:
        The path of the packaged catalogue.
    """
    packaged = resources.files("craft_worker.auth").joinpath("roles.json")
    return Path(str(packaged))


def shared_catalogue_path() -> Path | None:
    """The path of the shared catalogue in the monorepo, if it is there.

    The shared file is the source of truth. The packaged copy is a
    verbatim snapshot of it, and the test suite checks that the two
    still agree.

    Returns:
        The path of the shared catalogue, or ``None`` when the worker
        runs outside the monorepo.
    """
    candidate = Path(__file__).resolve().parents[5] / "packages" / "auth-core" / "roles.json"
    return candidate if candidate.is_file() else None


def load_role_catalogue(path: str | Path | None = None) -> RoleCatalogue:
    """Load the role catalogue.

    Args:
        path: An explicit catalogue to read. The packaged catalogue is
            used when it is not given.

    Returns:
        The catalogue.
    """
    source = Path(path) if path is not None else catalogue_path()
    if not source.is_file():
        raise FileNotFoundError(f"The role catalogue is missing: {source}")

    payload = json.loads(source.read_text(encoding="utf-8"))
    return _catalogue_from_payload(payload)


ROLES = load_role_catalogue()


def scopes_for_roles(
    roles: Iterable[str],
    catalogue: RoleCatalogue | None = None,
) -> list[str]:
    """Expand a set of roles into the scopes they grant.

    A role that grants ``*`` holds every scope the platform knows. The
    expansion is transitive and de-duplicated, so a caller never has to
    know which role granted which scope.

    Args:
        roles: The roles the principal holds.
        catalogue: The role catalogue.

    Returns:
        The scopes the roles grant, sorted.
    """
    active = catalogue if catalogue is not None else ROLES
    scopes: set[str] = set()

    for role in roles:
        definition = active.roles.get(role)
        if definition is None:
            continue

        for scope in definition.scopes:
            if scope == "*":
                scopes.update(active.scopes)
                continue
            scopes.add(scope)

    return sorted(scopes)


def principal_from_claims(
    claims: Mapping[str, Any],
    catalogue: RoleCatalogue | None = None,
) -> Principal:
    """Build the principal a token describes.

    The scopes are the union of the scopes on the token and the scopes
    its roles grant, so a caller can grant a scope either way.

    Args:
        claims: The claims the token carries.
        catalogue: The role catalogue.

    Returns:
        The principal.
    """
    active = catalogue if catalogue is not None else ROLES

    roles = _string_list(claims.get("roles"))
    scopes = set(scopes_for_roles(roles, active))
    scopes.update(_string_list(claims.get("scopes")))

    email = claims.get("email")
    tenant = claims.get("tenant")
    subject = claims.get("sub")

    return Principal(
        subject=subject if isinstance(subject, str) else "",
        email=email if isinstance(email, str) else None,
        roles=roles,
        scopes=sorted(scopes),
        tenant=tenant if isinstance(tenant, str) else None,
    )


def _string_list(value: Any) -> list[str]:
    """Read a claim that holds a list of strings.

    A claim that is not a list, and an entry that is not a string, is
    ignored, so a malformed token cannot smuggle in a scope.

    Args:
        value: The raw claim.

    Returns:
        The strings the claim holds.
    """
    if not isinstance(value, list):
        return []
    return [entry for entry in value if isinstance(entry, str)]


def has_scope(principal: Principal, required: str) -> bool:
    """Check whether a principal holds a scope.

    Args:
        principal: The principal making the request.
        required: The scope the route requires.

    Returns:
        Whether the principal holds it.
    """
    if required == "":
        return True
    return required in principal.scopes


def has_all_scopes(principal: Principal, required: Sequence[str]) -> bool:
    """Check whether a principal holds every one of the required scopes.

    Args:
        principal: The principal making the request.
        required: The scopes the route requires.

    Returns:
        Whether the principal holds all of them.
    """
    return all(has_scope(principal, scope) for scope in required)


def has_role(principal: Principal, role: str) -> bool:
    """Check whether a principal holds a role.

    Args:
        principal: The principal making the request.
        role: The role the route requires.

    Returns:
        Whether the principal holds it.
    """
    return role in principal.roles


def normalise_path(path: str) -> str:
    """Collapse a request path into the shape the catalogue uses.

    Args:
        path: The request path.

    Returns:
        The normalised path.
    """
    without_query = path.split("?")[0]
    trimmed = without_query.rstrip("/")
    return trimmed if trimmed else "/"


def scopes_for_route(
    method: str,
    path: str,
    catalogue: RoleCatalogue | None = None,
) -> list[str]:
    """The scopes a route requires.

    The lookup is by method and path, with the path parameters
    collapsed, so ``/v1/users/{id}`` matches a request to
    ``/v1/users/abc``.

    Args:
        method: The HTTP method.
        path: The request path.
        catalogue: The role catalogue.

    Returns:
        The required scopes.
    """
    active = catalogue if catalogue is not None else ROLES
    normalised = normalise_path(path)
    upper_method = method.upper()

    exact = active.route_scopes.get(f"{upper_method} {normalised}")
    if exact is not None:
        return list(exact)

    # A path with parameters is matched by collapsing the segments, so
    # `/v1/users/abc` resolves to `/v1/users/{id}`.
    segments = [segment for segment in normalised.split("/") if segment]
    for key, scopes in active.route_scopes.items():
        separator = key.find(" ")
        if separator < 0:
            continue

        key_method = key[:separator]
        key_path = key[separator + 1 :]

        if key_method != upper_method:
            continue

        key_segments = [segment for segment in key_path.split("/") if segment]
        if len(key_segments) != len(segments):
            continue

        matches = all(
            segment.startswith("{") or segment == segments[index]
            for index, segment in enumerate(key_segments)
        )
        if matches:
            return list(scopes)

    return []

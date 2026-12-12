"""The Craft module contract for Python services.

The types and rules here mirror packages/module-manifest exactly, so a
manifest written for one runtime behaves identically in all four.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

__all__ = [
    "Capability",
    "ConfigKey",
    "ConfigType",
    "Event",
    "Issue",
    "Job",
    "Maintainer",
    "Manifest",
    "Route",
    "Slo",
    "SloAvailability",
    "SloLatency",
    "Table",
    "format_issues",
    "parse_manifest",
    "validate_manifest",
]


class Capability(str):
    """A capability a module can contribute to the platform.

    This is a plain string subclass rather than an enum: parsing stays
    lenient, so an unknown capability reaches the validator and is
    reported as ``provides.enum`` instead of failing during parsing.
    The same rule holds in every runtime.
    """

    HTTP_ROUTES = "http.routes"
    DB_TABLES = "db.tables"
    JOBS = "jobs"
    EVENTS = "events"
    POLICIES = "policies"
    CLI_COMMANDS = "cli.commands"

    @classmethod
    def known(cls) -> frozenset[str]:
        """Return every capability the platform recognises."""
        return frozenset(
            {
                cls.HTTP_ROUTES,
                cls.DB_TABLES,
                cls.JOBS,
                cls.EVENTS,
                cls.POLICIES,
                cls.CLI_COMMANDS,
            }
        )


class ConfigType(str):
    """The type of a configuration value.

    Like :class:`Capability`, this is a plain string subclass so that an
    unknown type reaches the validator instead of failing during
    parsing.
    """

    STRING = "string"
    INTEGER = "integer"
    NUMBER = "number"
    BOOLEAN = "boolean"
    ARRAY = "array"
    OBJECT = "object"

    @classmethod
    def known(cls) -> frozenset[str]:
        """Return every configuration type the platform recognises."""
        return frozenset({cls.STRING, cls.INTEGER, cls.NUMBER, cls.BOOLEAN, cls.ARRAY, cls.OBJECT})


@dataclass(slots=True)
class ConfigKey:
    """A configuration key a module reads."""

    key: str
    type: ConfigType
    default: Any = None
    required: bool = False
    description: str | None = None
    secret: bool = False


@dataclass(slots=True)
class SloAvailability:
    """The availability objective of a module."""

    target: float
    window: str = "30d"


@dataclass(slots=True)
class SloLatency:
    """The latency objective of a module."""

    target: float
    threshold_ms: int


@dataclass(slots=True)
class Slo:
    """The set of objectives a module is held to."""

    availability: SloAvailability
    latency: SloLatency


@dataclass(slots=True)
class Route:
    """An HTTP route a module contributes."""

    method: str
    path: str
    operation_id: str | None = None
    auth: bool = True
    scopes: list[str] = field(default_factory=list)


@dataclass(slots=True)
class Table:
    """A table a module owns."""

    name: str
    description: str | None = None


@dataclass(slots=True)
class Job:
    """A background job a module schedules."""

    name: str
    schedule: str
    description: str | None = None


@dataclass(slots=True)
class Event:
    """An event type a module publishes or subscribes to."""

    name: str
    publishes: bool = False
    subscribes: bool = False
    description: str | None = None


@dataclass(slots=True)
class Maintainer:
    """A module maintainer."""

    name: str
    email: str | None = None


@dataclass(slots=True)
class Manifest:
    """The declarative contract of a module."""

    id: str
    version: str
    platform: str
    provides: list[Capability]
    requires: list[str] = field(default_factory=list)
    description: str | None = None
    maintainers: list[Maintainer] = field(default_factory=list)
    config: list[ConfigKey] = field(default_factory=list)
    slo: Slo | None = None
    routes: list[Route] = field(default_factory=list)
    tables: list[Table] = field(default_factory=list)
    jobs: list[Job] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)


@dataclass(slots=True)
class Issue:
    """A single problem found in a manifest."""

    path: str
    message: str
    rule: str


_ID_PATTERN = re.compile(r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$")
_VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$")
_TABLE_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")
_EVENT_PATTERN = re.compile(r"^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$")
_CONFIG_KEY_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]*$")
_WINDOW_PATTERN = re.compile(r"^\d+[smhdwy]$")
_PLATFORM_PATTERN = re.compile(r"^[\s^~><=v\d.|*]+$")

_METHODS = {"get", "post", "put", "patch", "delete"}


def validate_manifest(manifest: Manifest) -> list[Issue]:
    """Check a manifest and return every problem found.

    Args:
        manifest: The manifest to validate.

    Returns:
        Every issue found. Empty when the manifest is valid.
    """
    issues: list[Issue] = []

    if not manifest.id:
        issues.append(Issue("id", "id is required", "id.required"))
    elif not _ID_PATTERN.match(manifest.id):
        issues.append(Issue("id", f'id "{manifest.id}" must be lower kebab-case', "id.format"))

    # A YAML scalar such as `1.0` parses as a number; coerce it so the
    # format check, not the type, decides the outcome.
    version = _normalize_scalar(manifest.version)
    if not version:
        issues.append(Issue("version", "version is required", "version.required"))
    elif not _VERSION_PATTERN.match(version):
        issues.append(
            Issue(
                "version",
                f'version "{version}" must be semantic (major.minor.patch)',
                "version.format",
            )
        )

    if not manifest.platform:
        issues.append(Issue("platform", "platform is required", "platform.required"))
    elif not _PLATFORM_PATTERN.match(manifest.platform):
        issues.append(
            Issue(
                "platform",
                f'platform "{manifest.platform}" is not a valid version range',
                "platform.format",
            )
        )

    if not manifest.provides:
        issues.append(
            Issue("provides", "provides must list at least one capability", "provides.minItems")
        )
    seen_provides: set[Capability] = set()
    for index, capability in enumerate(manifest.provides):
        if capability not in Capability.known():
            issues.append(
                Issue(
                    f"provides[{index}]",
                    f'unknown capability "{capability}"',
                    "provides.enum",
                )
            )
            continue
        if capability in seen_provides:
            issues.append(
                Issue(
                    f"provides[{index}]",
                    f'duplicate capability "{capability}"',
                    "provides.uniqueItems",
                )
            )
        seen_provides.add(capability)

    seen_requires: set[str] = set()
    for index, dependency in enumerate(manifest.requires):
        if not _ID_PATTERN.match(dependency):
            issues.append(
                Issue(
                    f"requires[{index}]",
                    f'dependency "{dependency}" must be lower kebab-case',
                    "requires.format",
                )
            )
            continue
        if dependency in seen_requires:
            issues.append(
                Issue(
                    f"requires[{index}]",
                    f'duplicate dependency "{dependency}"',
                    "requires.uniqueItems",
                )
            )
        seen_requires.add(dependency)
    if manifest.id in seen_requires:
        issues.append(
            Issue(
                "requires",
                f'module "{manifest.id}" cannot require itself',
                "requires.selfReference",
            )
        )

    seen_config: set[str] = set()
    for index, entry in enumerate(manifest.config):
        path = f"config[{index}]"
        if not _CONFIG_KEY_PATTERN.match(entry.key):
            issues.append(
                Issue(
                    f"{path}.key",
                    f'config key "{entry.key}" must be upper snake case',
                    "config.key.format",
                )
            )
        elif entry.key in seen_config:
            issues.append(
                Issue(
                    f"{path}.key",
                    f'duplicate config key "{entry.key}"',
                    "config.key.uniqueItems",
                )
            )
        else:
            seen_config.add(entry.key)

        if entry.type not in ConfigType.known():
            issues.append(
                Issue(
                    f"{path}.type",
                    f'config type "{entry.type}" is not a known type',
                    "config.type.enum",
                )
            )

    if manifest.slo is not None:
        if not 0.9 <= manifest.slo.availability.target <= 1:
            issues.append(
                Issue(
                    "slo.availability.target",
                    "availability target must be between 0.9 and 1",
                    "slo.availability.range",
                )
            )
        if manifest.slo.availability.window and not _WINDOW_PATTERN.match(
            manifest.slo.availability.window
        ):
            issues.append(
                Issue(
                    "slo.availability.window",
                    f'availability window "{manifest.slo.availability.window}" must look like 30d',
                    "slo.availability.window.format",
                )
            )
        if not 0.5 <= manifest.slo.latency.target <= 1:
            issues.append(
                Issue(
                    "slo.latency.target",
                    "latency target must be between 0.5 and 1",
                    "slo.latency.range",
                )
            )
        if manifest.slo.latency.threshold_ms < 1:
            issues.append(
                Issue(
                    "slo.latency.threshold_ms",
                    "latency threshold_ms must be a positive integer",
                    "slo.latency.threshold",
                )
            )

    seen_routes: set[str] = set()
    for index, route in enumerate(manifest.routes):
        path = f"routes[{index}]"
        if route.method not in _METHODS:
            issues.append(
                Issue(
                    f"{path}.method",
                    f'unknown method "{route.method}"',
                    "routes.method.enum",
                )
            )
        if not route.path.startswith("/"):
            issues.append(Issue(f"{path}.path", "path must start with a slash", "routes.path"))
        signature = f"{route.method.upper()} {route.path}"
        if signature in seen_routes:
            issues.append(Issue(path, f'duplicate route "{signature}"', "routes.uniqueItems"))
        seen_routes.add(signature)

    seen_tables: set[str] = set()
    for index, table in enumerate(manifest.tables):
        path = f"tables[{index}]"
        if not _TABLE_PATTERN.match(table.name):
            issues.append(
                Issue(
                    f"{path}.name",
                    f'table name "{table.name}" must be lower snake case',
                    "tables.name.format",
                )
            )
        elif table.name in seen_tables:
            issues.append(
                Issue(
                    f"{path}.name",
                    f'duplicate table "{table.name}"',
                    "tables.name.uniqueItems",
                )
            )
        else:
            seen_tables.add(table.name)

    seen_jobs: set[str] = set()
    for index, job in enumerate(manifest.jobs):
        path = f"jobs[{index}]"
        if not _ID_PATTERN.match(job.name):
            issues.append(
                Issue(
                    f"{path}.name",
                    f'job name "{job.name}" must be lower kebab-case',
                    "jobs.name.format",
                )
            )
        elif job.name in seen_jobs:
            issues.append(
                Issue(f"{path}.name", f'duplicate job "{job.name}"', "jobs.name.uniqueItems")
            )
        else:
            seen_jobs.add(job.name)
        if not job.schedule:
            issues.append(
                Issue(f"{path}.schedule", "schedule is required", "jobs.schedule.required")
            )

    seen_events: set[str] = set()
    for index, event in enumerate(manifest.events):
        path = f"events[{index}]"
        if not _EVENT_PATTERN.match(event.name):
            issues.append(
                Issue(
                    f"{path}.name",
                    f'event name "{event.name}" must be dotted lower case, e.g. users.created',
                    "events.name.format",
                )
            )
        elif event.name in seen_events:
            issues.append(
                Issue(
                    f"{path}.name",
                    f'duplicate event "{event.name}"',
                    "events.name.uniqueItems",
                )
            )
        else:
            seen_events.add(event.name)

    return issues


def _normalize_scalar(value: Any) -> str:
    """Render a YAML scalar as the canonical string every runtime agrees on.

    A YAML scalar such as `1.0` parses as a float. Rendering it as `1`
    would disagree with the runtimes that preserve the literal form, so
    an integral float keeps one decimal place.
    """
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, float) and value.is_integer():
        return f"{value:.1f}"
    return str(value)


def format_issues(issues: list[Issue]) -> str:
    """Render validation issues as a readable report.

    Args:
        issues: The issues to render.

    Returns:
        The formatted report.
    """
    lines = [f"  - {issue.path or '(root)'}: {issue.message} [{issue.rule}]" for issue in issues]
    return "manifest validation failed:\n" + "\n".join(lines)


def parse_manifest(source: str) -> Manifest:
    """Parse and validate a YAML manifest.

    Args:
        source: The YAML document.

    Returns:
        The parsed manifest.

    Raises:
        ValueError: When the document is invalid.
    """
    import yaml

    try:
        raw = yaml.safe_load(source)
    except yaml.YAMLError as error:
        raise ValueError(f"manifest is not valid YAML: {error}") from error

    if not isinstance(raw, dict):
        raise ValueError("manifest must be a mapping")

    manifest = _from_mapping(raw)

    issues = validate_manifest(manifest)
    if issues:
        raise ValueError(format_issues(issues))

    return manifest


def _from_mapping(raw: dict[str, Any]) -> Manifest:
    """Build a manifest from a parsed YAML mapping."""
    return Manifest(
        id=raw.get("id", ""),
        version=str(raw.get("version", "") or ""),
        platform=raw.get("platform", ""),
        description=raw.get("description"),
        maintainers=[Maintainer(**entry) for entry in raw.get("maintainers", [])],
        provides=[Capability(entry) for entry in raw.get("provides", [])],
        requires=list(raw.get("requires", [])),
        config=[
            ConfigKey(
                key=entry.get("key", ""),
                type=ConfigType(entry.get("type", "string")),
                default=entry.get("default"),
                required=entry.get("required", False),
                description=entry.get("description"),
                secret=entry.get("secret", False),
            )
            for entry in raw.get("config", [])
        ],
        slo=(
            Slo(
                availability=SloAvailability(
                    target=raw["slo"]["availability"]["target"],
                    window=raw["slo"]["availability"].get("window", "30d"),
                ),
                latency=SloLatency(
                    target=raw["slo"]["latency"]["target"],
                    threshold_ms=raw["slo"]["latency"]["threshold_ms"],
                ),
            )
            if raw.get("slo")
            else None
        ),
        routes=[
            Route(
                method=entry.get("method", ""),
                path=entry.get("path", ""),
                operation_id=entry.get("operation_id"),
                auth=entry.get("auth", True),
                scopes=list(entry.get("scopes", [])),
            )
            for entry in raw.get("routes", [])
        ],
        tables=[
            Table(name=entry.get("name", ""), description=entry.get("description"))
            for entry in raw.get("tables", [])
        ],
        jobs=[
            Job(
                name=entry.get("name", ""),
                schedule=entry.get("schedule", ""),
                description=entry.get("description"),
            )
            for entry in raw.get("jobs", [])
        ],
        events=[
            Event(
                name=entry.get("name", ""),
                publishes=entry.get("publishes", False),
                subscribes=entry.get("subscribes", False),
                description=entry.get("description"),
            )
            for entry in raw.get("events", [])
        ],
    )

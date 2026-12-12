"""Tests for the Craft module contract."""

from __future__ import annotations

import pytest

from craft_worker.module import (
    Capability,
    ConfigKey,
    ConfigType,
    Manifest,
    Route,
    Slo,
    SloAvailability,
    SloLatency,
    parse_manifest,
    validate_manifest,
)
from craft_worker.module.registry import Definition, ModuleContext, Registry, Request, Response


def manifest(module_id: str, requires: list[str] | None = None) -> Manifest:
    """Build a valid manifest for tests."""
    return Manifest(
        id=module_id,
        version="1.0.0",
        platform=">=0.1.0",
        provides=[Capability.HTTP_ROUTES],
        requires=requires or [],
    )


def test_validate_accepts_minimal_manifest() -> None:
    assert validate_manifest(manifest("users")) == []


def test_validate_rejects_bad_id() -> None:
    issues = validate_manifest(manifest("Users_Module"))

    assert issues
    assert issues[0].rule == "id.format"


def test_validate_rejects_self_dependency() -> None:
    issues = validate_manifest(manifest("users", ["users"]))

    assert any(issue.rule == "requires.selfReference" for issue in issues)


def test_validate_rejects_duplicate_route() -> None:
    subject = manifest("users")
    subject.routes = [Route(method="get", path="/v1/users"), Route(method="get", path="/v1/users")]

    issues = validate_manifest(subject)

    assert any(issue.rule == "routes.uniqueItems" for issue in issues)


def test_validate_rejects_slo_out_of_range() -> None:
    subject = manifest("users")
    subject.slo = Slo(
        availability=SloAvailability(target=0.5),
        latency=SloLatency(target=0.99, threshold_ms=250),
    )

    issues = validate_manifest(subject)

    assert any(issue.rule == "slo.availability.range" for issue in issues)


def test_validate_rejects_duplicate_config_key() -> None:
    subject = manifest("users")
    subject.config = [
        ConfigKey(key="MAX_SIZE", type=ConfigType.INTEGER),
        ConfigKey(key="MAX_SIZE", type=ConfigType.INTEGER),
    ]

    issues = validate_manifest(subject)

    assert any(issue.rule == "config.key.uniqueItems" for issue in issues)


def test_parse_manifest_from_yaml() -> None:
    subject = parse_manifest(
        """
id: users
version: 1.0.0
platform: ">=0.1.0"
provides:
  - http.routes
routes:
  - method: get
    path: /v1/users
"""
    )

    assert subject.id == "users"
    assert subject.provides == [Capability.HTTP_ROUTES]
    assert subject.routes[0].auth is True


def test_parse_manifest_rejects_invalid() -> None:
    with pytest.raises(ValueError, match="manifest validation failed"):
        parse_manifest("id: Bad_Id\nversion: 1.0.0\n")


@pytest.mark.asyncio
async def test_registry_resolves_dependency_order() -> None:
    registry = Registry()
    registry.register(Definition(manifest=manifest("c", ["b"])))
    registry.register(Definition(manifest=manifest("b", ["a"])))
    registry.register(Definition(manifest=manifest("a")))

    ordered = registry.resolve_order()

    assert [entry.manifest.id for entry in ordered] == ["a", "b", "c"]


@pytest.mark.asyncio
async def test_registry_starts_modules_in_order() -> None:
    registry = Registry()
    order: list[str] = []

    def make(module_id: str, requires: list[str]) -> Definition:
        def register(_context: ModuleContext) -> None:
            order.append(module_id)

        return Definition(manifest=manifest(module_id, requires), register=register)

    registry.register(make("c", ["b"]))
    registry.register(make("b", ["a"]))
    registry.register(make("a", []))

    await registry.start()

    assert order == ["a", "b", "c"]


@pytest.mark.asyncio
async def test_registry_detects_cycle() -> None:
    registry = Registry()
    registry.register(Definition(manifest=manifest("a", ["b"])))
    registry.register(Definition(manifest=manifest("b", ["a"])))

    with pytest.raises(ValueError, match="cycle detected"):
        registry.resolve_order()


@pytest.mark.asyncio
async def test_registry_reports_missing_dependency() -> None:
    registry = Registry()
    registry.register(Definition(manifest=manifest("a", ["missing"])))

    with pytest.raises(ValueError, match="not registered"):
        registry.resolve_order()


@pytest.mark.asyncio
async def test_registry_rejects_duplicate_id() -> None:
    registry = Registry()
    registry.register(Definition(manifest=manifest("users")))

    with pytest.raises(ValueError, match="already registered"):
        registry.register(Definition(manifest=manifest("users")))


@pytest.mark.asyncio
async def test_registry_matches_longest_route() -> None:
    registry = Registry()

    async def root(_request: Request) -> Response:
        return Response(status=200, body="root")

    async def specific(_request: Request) -> Response:
        return Response(status=200, body="specific")

    registry.register(
        Definition(
            manifest=manifest("users"),
            routes={"/": root, "/42": specific},
        )
    )

    matched = registry.match("/users/42")

    assert matched is not None
    handler, registered = matched
    assert registered.manifest.id == "users"

    response = await handler(Request(method="GET", path="/42"))
    assert response.body == "specific"


@pytest.mark.asyncio
async def test_registry_disposes_on_failed_start() -> None:
    registry = Registry()
    disposed: list[str] = []

    def good_register(_context: ModuleContext) -> None:
        return None

    def good_dispose(_context: ModuleContext) -> None:
        disposed.append("good")

    def bad_register(_context: ModuleContext) -> None:
        raise RuntimeError("boom")

    registry.register(
        Definition(manifest=manifest("good"), register=good_register, dispose=good_dispose)
    )
    registry.register(Definition(manifest=manifest("bad", ["good"]), register=bad_register))

    with pytest.raises(RuntimeError, match="boom"):
        await registry.start()

    assert disposed == ["good"]


@pytest.mark.asyncio
async def test_registry_stops_in_reverse_order() -> None:
    registry = Registry()
    order: list[str] = []

    def make(module_id: str, requires: list[str]) -> Definition:
        def dispose(_context: ModuleContext) -> None:
            order.append(module_id)

        return Definition(manifest=manifest(module_id, requires), dispose=dispose)

    registry.register(make("b", ["a"]))
    registry.register(make("a", []))

    await registry.stop()

    assert order == ["b", "a"]


@pytest.mark.asyncio
async def test_registry_rejects_duplicate_table() -> None:
    registry = Registry()
    registry.register(Definition(manifest=manifest("a"), tables={"shared": {"kind": "table"}}))
    registry.register(Definition(manifest=manifest("b"), tables={"shared": {"kind": "table"}}))

    with pytest.raises(ValueError, match="declared more than once"):
        registry.tables()

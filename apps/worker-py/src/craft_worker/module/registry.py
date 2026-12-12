"""The module registry for Python services.

Modules are registered in any order; the registry resolves the load order
from the ``requires`` field so a module is always initialised after
everything it depends on.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from craft_worker.module import Manifest, validate_manifest

__all__ = [
    "Definition",
    "Handler",
    "ModuleContext",
    "Principal",
    "Registered",
    "Registry",
    "Request",
    "Response",
]


@dataclass(slots=True)
class Principal:
    """The authenticated caller."""

    subject: str
    roles: list[str] = field(default_factory=list)
    scopes: list[str] = field(default_factory=list)
    tenant: str | None = None


@dataclass(slots=True)
class Request:
    """A request handled by a module.

    The shape is deliberately framework-neutral: the HTTP runtime adapts
    whatever framework it uses into this structure.
    """

    method: str
    path: str
    query: dict[str, list[str]] = field(default_factory=dict)
    body: Any = None
    headers: dict[str, str] = field(default_factory=dict)
    principal: Principal | None = None


@dataclass(slots=True)
class Response:
    """A response produced by a module."""

    status: int
    headers: dict[str, str] = field(default_factory=dict)
    body: Any = None


@dataclass(slots=True)
class ModuleContext:
    """Handed to a module when it is registered."""

    manifest: Manifest
    module_id: str
    config: dict[str, Any] = field(default_factory=dict)
    logger: logging.Logger | None = None


Handler = Callable[[Request], Awaitable[Response] | Response]
JobHandler = Callable[[ModuleContext], Awaitable[None] | None]
EventHandler = Callable[[Any, ModuleContext], Awaitable[None] | None]


@dataclass(slots=True)
class Definition:
    """A module definition."""

    manifest: Manifest
    routes: dict[str, Handler] = field(default_factory=dict)
    tables: dict[str, Any] = field(default_factory=dict)
    jobs: dict[str, JobHandler] = field(default_factory=dict)
    events: dict[str, EventHandler] = field(default_factory=dict)
    register: Callable[[ModuleContext], Awaitable[None] | None] | None = None
    dispose: Callable[[ModuleContext], Awaitable[None] | None] | None = None


@dataclass(slots=True)
class Registered:
    """A module that has been registered."""

    manifest: Manifest
    definition: Definition
    context: ModuleContext


class Registry:
    """Holds the modules of a service."""

    def __init__(
        self,
        resolve_config: Callable[[Manifest], dict[str, Any]] | None = None,
    ) -> None:
        self._modules: dict[str, Registered] = {}
        self._resolve_config = resolve_config or (lambda _manifest: {})

    def register(self, definition: Definition) -> None:
        """Add a module to the registry.

        Args:
            definition: The module to register.

        Raises:
            ValueError: When the module id is already registered or the
                manifest is invalid.
        """
        module_id = definition.manifest.id
        if module_id in self._modules:
            raise ValueError(f'module "{module_id}" is already registered')

        issues = validate_manifest(definition.manifest)
        if issues:
            from craft_worker.module import format_issues

            raise ValueError(
                f'module "{module_id}" has an invalid manifest:\n{format_issues(issues)}'
            )

        self._modules[module_id] = Registered(
            manifest=definition.manifest,
            definition=definition,
            context=ModuleContext(
                manifest=definition.manifest,
                module_id=module_id,
                config=self._resolve_config(definition.manifest),
                logger=logging.getLogger(f"craft.module.{module_id}"),
            ),
        )

    def resolve_order(self) -> list[Registered]:
        """Return the modules in dependency order.

        Raises:
            ValueError: When a dependency is missing or the graph has a
                cycle.
        """
        missing = [
            f'{module_id} requires "{dependency}" which is not registered'
            for module_id, registered in self._modules.items()
            for dependency in registered.manifest.requires
            if dependency not in self._modules
        ]
        if missing:
            raise ValueError("unresolved module dependencies:\n  " + "\n  ".join(missing))

        ordered: list[Registered] = []
        state: dict[str, int] = {}
        stack: list[str] = []

        def visit(module_id: str) -> None:
            current = state.get(module_id, 0)
            if current == 2:
                return
            if current == 1:
                start = stack.index(module_id)
                cycle = [*stack[start:], module_id]
                raise ValueError("module dependency cycle detected: " + " -> ".join(cycle))

            state[module_id] = 1
            stack.append(module_id)

            for dependency in self._modules[module_id].manifest.requires:
                visit(dependency)

            stack.pop()
            state[module_id] = 2
            ordered.append(self._modules[module_id])

        for module_id in sorted(self._modules):
            visit(module_id)

        return ordered

    async def start(self) -> list[Registered]:
        """Resolve the load order and initialise every module.

        If any module fails to initialise, the ones already started are
        disposed, so the process does not end up half-initialised.

        Returns:
            The modules in load order.

        Raises:
            ValueError: When a module fails to initialise.
        """
        ordered = self.resolve_order()
        started: list[Registered] = []

        try:
            for registered in ordered:
                if registered.definition.register is not None:
                    result = registered.definition.register(registered.context)
                    if hasattr(result, "__await__"):
                        await result
                started.append(registered)
        except Exception:
            for registered in reversed(started):
                if registered.definition.dispose is not None:
                    try:
                        result = registered.definition.dispose(registered.context)
                        if hasattr(result, "__await__"):
                            await result
                    except Exception:
                        # A failing dispose must not mask the original error.
                        pass
            raise

        return started

    async def stop(self) -> None:
        """Dispose every module in reverse dependency order."""
        for registered in reversed(self.resolve_order()):
            if registered.definition.dispose is not None:
                result = registered.definition.dispose(registered.context)
                if hasattr(result, "__await__"):
                    await result

    def get(self, module_id: str) -> Registered | None:
        """Return a registered module by id."""
        return self._modules.get(module_id)

    def match(self, path: str) -> tuple[Handler, Registered] | None:
        """Find the handler for a request path.

        The longest matching prefix wins, so a module can expose a
        specific route alongside a catch-all.

        Args:
            path: The request path, including the module prefix.

        Returns:
            The handler and the module that owns it, if any.
        """
        best: tuple[Handler, Registered, int] | None = None

        for registered in self._modules.values():
            prefix = f"/{registered.manifest.id}"
            if not path.startswith(prefix):
                continue

            for route_path, handler in registered.definition.routes.items():
                full_path = prefix if route_path == "/" else f"{prefix}{route_path}"
                matches = full_path == path or (
                    path.startswith(f"{full_path}/") and full_path != "/"
                )
                if not matches:
                    continue

                if best is None or len(full_path) > best[2]:
                    best = (handler, registered, len(full_path))

        return (best[0], best[1]) if best else None

    def tables(self) -> dict[str, Any]:
        """Collect every table declaration, keyed by table name.

        Raises:
            ValueError: When two modules declare the same table.
        """
        tables: dict[str, Any] = {}
        for registered in self.resolve_order():
            for name, schema in registered.definition.tables.items():
                if name in tables:
                    raise ValueError(f'table "{name}" is declared more than once')
                tables[name] = schema
        return tables

    async def publish(self, name: str, payload: Any) -> None:
        """Publish an event to every module that subscribes to it.

        Args:
            name: The event name.
            payload: The event payload.
        """
        for registered in self.resolve_order():
            handler = registered.definition.events.get(name)
            if handler is None:
                continue
            result = handler(payload, registered.context)
            if hasattr(result, "__await__"):
                await result

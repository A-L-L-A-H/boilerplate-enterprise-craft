"""Validate Craft module manifests using the Python runtime.

The same manifest is validated by every runtime, so a manifest that passes
here passes in the TypeScript, Go and Rust services too. Running all four
is part of ``make module validate``.
"""

from __future__ import annotations

import sys
from pathlib import Path

from craft_worker.module import parse_manifest

__all__ = ["find_manifests", "validate_paths"]

_SKIP_DIRECTORIES = {"node_modules", ".git", "target", ".venv"}


def find_manifests(targets: list[str]) -> list[Path]:
    """Collect every manifest file under the given targets.

    Args:
        targets: Files or directories to search.

    Returns:
        The manifest paths, sorted.

    Raises:
        FileNotFoundError: When a target does not exist.
    """
    found: list[Path] = []

    for target in targets:
        path = Path(target)
        if not path.exists():
            # A missing directory simply means there are no modules yet.
            print(f"  --   {target}: path does not exist, skipping")
            continue

        if path.is_file():
            found.append(path)
            continue

        for candidate in sorted(path.rglob("manifest.y*ml")):
            if any(part in _SKIP_DIRECTORIES for part in candidate.parts):
                continue
            found.append(candidate)

    return sorted(set(found))


def validate_paths(targets: list[str]) -> int:
    """Validate the manifests under the given targets.

    Args:
        targets: Files or directories to search.

    Returns:
        The number of invalid manifests.
    """
    manifests = find_manifests(targets)

    if not manifests:
        print("No module manifests found.")
        return 0

    failures = 0
    for path in manifests:
        try:
            manifest = parse_manifest(path.read_text(encoding="utf-8"))
        except ValueError as error:
            failures += 1
            print(f"  FAIL  {path}")
            print(f"        {error}")
            continue
        print(f"  ok    {path} ({manifest.id})")

    print()
    if failures == 0:
        print(f"{len(manifests)} manifest(s) valid.")
    else:
        print(f"{failures} of {len(manifests)} manifest(s) invalid.")
    return failures


def main() -> None:
    """Entry point for the module validator."""
    targets = sys.argv[1:] or ["modules"]
    failures = validate_paths(targets)
    raise SystemExit(1 if failures else 0)


if __name__ == "__main__":
    main()

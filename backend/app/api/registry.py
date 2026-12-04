"""Auto-discovery of API routers.

Imports every :mod:`app.api` submodule that exposes a module-level ``router``
and returns them so :mod:`app.main` can register them without being edited for
every new feature area.
"""
from __future__ import annotations

from importlib import import_module
from pathlib import Path
import pkgutil
import sys

API_PACKAGE = "app.api"

# Modules that are not feature-area routers (package init, this module).
_SKIP_MODULES = {"__init__", "registry"}

# Fallback list for frozen/PyInstaller builds where pkgutil.iter_modules on
# filesystem paths returns empty because modules live inside PYZ archives.
_FROZEN_FALLBACK_MODULES = (
    "anki_template_routes",
    "capture",
    "cloud",
    "dictionary",
    "grammar",
    "known_words",
    "link",
    "link_analysis",
    "link_episode",
    "manga_stream",
    "review_routes",
    "study_modes",
    "study_pdf",
    "subtitle",
    "system",
    "vocab_inventory",
    "vocab_practice",
)


def _discover_module_names() -> list[str]:
    here = Path(__file__).resolve().parent
    names = [
        entry.name
        for entry in pkgutil.iter_modules([str(here)])
        if entry.name not in _SKIP_MODULES
    ]
    if names:
        return names

    # Frozen / PyInstaller fallback: inspect importer TOC if available, else static list
    seen: set[str] = set()
    discovered: list[str] = []
    pkg = import_module(API_PACKAGE)
    loader = getattr(pkg, "__loader__", None)
    toc = getattr(loader, "toc", None)
    prefix = f"{API_PACKAGE}."
    if toc:
        for mod_name in sorted(toc):
            if mod_name.startswith(prefix):
                sub = mod_name[len(prefix):]
                if "." not in sub and sub not in _SKIP_MODULES and sub not in seen:
                    seen.add(sub)
                    discovered.append(sub)
    for sub in _FROZEN_FALLBACK_MODULES:
        if sub not in _SKIP_MODULES and sub not in seen:
            seen.add(sub)
            discovered.append(sub)
    return discovered


def discover_routers() -> list:
    """Import every ``app/api/*.py`` module exposing a ``router`` and return them.

    Only modules that bind a module-level ``router`` (an
    :class:`fastapi.APIRouter`) are returned. Existing routers bound under
    other names (e.g. ``subtitle_router``) are intentionally left to be
    registered explicitly in :mod:`app.main` to avoid double registration.
    """
    routers: list = []
    for name in _discover_module_names():
        module = import_module(f"{API_PACKAGE}.{name}")
        router = getattr(module, "router", None)
        if router is not None:
            routers.append(router)
    return routers

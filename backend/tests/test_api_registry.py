def test_discover_routers_works_when_pkgutil_empty(monkeypatch):
    from app.api import registry

    monkeypatch.setattr(registry.pkgutil, "iter_modules", lambda *_args, **_kwargs: [])
    routers = registry.discover_routers()
    prefixes = {getattr(r, "prefix", "") for r in routers}
    assert "/api/link" in prefixes or any(
        "/api/link/series" in getattr(route, "path", "")
        for r in routers
        for route in getattr(r, "routes", [])
    )
    assert any(
        "/api/vocab/inventory" in getattr(route, "path", "")
        for r in routers
        for route in getattr(r, "routes", [])
    )

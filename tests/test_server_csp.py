"""The Content-Security-Policy a look's page is served with (AG82).

The policy has to keep every look working, so these tests check it against
what the views in web/ actually load. tests/test_view_csp.mjs does the same in
a browser, where a blocked file shows up as a violation.
"""
from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

import afterglow.server as server
from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.server import CSP_HEADER, Hub, create_app, view_csp

WEB = Path(__file__).resolve().parent.parent / "web"


def looks() -> list[str]:
    return sorted(path.parent.name for path in (WEB / "views").glob("*/index.html"))


def app_for(tmp_path: Path, host: str = "127.0.0.1", port: int = 8765):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": False}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    return create_app(engine, hub, host, port)


def directives(policy: str) -> dict[str, list[str]]:
    out = {}
    for part in policy.split(";"):
        words = part.split()
        if words:
            out[words[0]] = words[1:]
    return out


# MARK: The header is there


def test_every_look_page_carries_the_policy(tmp_path):
    assert len(looks()) >= 15
    app = app_for(tmp_path)
    with TestClient(app) as client:
        for look in looks():
            response = client.get(f"/views/{look}/")
            assert response.status_code == 200, look
            assert response.headers.get(CSP_HEADER) == view_csp("127.0.0.1", 8765), look


def test_the_policy_goes_with_the_page_and_nowhere_else(tmp_path):
    """A stylesheet, a script, an image, the debug page and /health keep none."""
    app = app_for(tmp_path)
    with TestClient(app) as client:
        for url in ("/views/kinetic/kinetic.css", "/views/kinetic/kinetic.js", "/shared/client.js",
                    "/shared/fonts/inter-latin-wght-normal.woff2", "/shared/data/places.json",
                    "/test/", "/health"):
            response = client.get(url)
            assert response.status_code == 200, url
            assert CSP_HEADER not in response.headers, f"{url} got a policy it does not need"


def test_the_debug_page_keeps_its_own_inline_script(tmp_path):
    """web/test/ is a developer's tool: a policy would block its inline module."""
    page = (WEB / "test" / "index.html").read_text(encoding="utf-8")
    assert "<script type=\"module\">" in page  # inline, so no policy there
    with TestClient(app_for(tmp_path)) as client:
        assert CSP_HEADER not in client.get("/test/").headers


# MARK: What the policy says


def test_the_policy_lists_what_the_views_load():
    policy = directives(view_csp("127.0.0.1", 8765))
    assert list(policy) == [
        "default-src", "script-src", "style-src", "img-src", "font-src",
        "media-src", "connect-src", "frame-ancestors", "base-uri", "form-action",
    ]
    assert policy["default-src"] == ["'none'"]  # nothing gets in by default
    # Module scripts from this server; no look has an inline script or an eval.
    assert policy["script-src"] == ["'self'"]
    # The views add <style> elements and style attributes at run time
    # (web/shared/backdrop.js, controlbar.js, cursor.js, quickpanel.js, ...).
    assert policy["style-src"] == ["'self'", "'unsafe-inline'"]
    # Covers (/art/), the icons, and the SVG backgrounds a look builds as data: URLs.
    assert policy["img-src"] == ["'self'", "data:", "blob:"]
    assert policy["font-src"] == ["'self'"]  # web/shared/fonts/
    # Motion artwork: the app's own mp4 (/motion/).
    assert policy["media-src"] == ["'self'", "blob:"]
    assert policy["base-uri"] == ["'none'"]
    assert policy["form-action"] == ["'none'"]


def test_the_policy_allows_the_backend_websocket():
    policy = directives(view_csp("127.0.0.1", 8765))
    connect = policy["connect-src"]
    assert "'self'" in connect  # every fetch: data/*.json, the icons, its own socket
    assert "ws://127.0.0.1:8765" in connect  # this server's own socket
    # client.js follows a ?ws= value on any loopback port, for development
    assert "ws://localhost:*" in connect
    # An IPv6 literal is not a source Chromium accepts (it logs "contains an
    # invalid source" and drops it); the page's own origin covers that case.
    assert not [word for word in connect if "[" in word]
    # an unusual host is the app's own too, at its real port only
    connect = directives(view_csp("192.168.1.20", 9000))["connect-src"]
    assert "ws://192.168.1.20:9000" in connect
    assert "ws://127.0.0.1:9000" not in connect  # the loopback entries are any-port


def test_the_policy_does_not_let_another_site_frame_a_look():
    policy = directives(view_csp("127.0.0.1", 8765))
    ancestors = policy["frame-ancestors"]
    assert "'self'" in ancestors
    assert "file:" in ancestors  # the app's own windows (electron/settings, home preview)
    for word in ancestors:
        assert not word.startswith(("http://", "https://", "*")), f"{word} would allow a website"
        assert word != "*"


def test_the_policy_names_the_port_the_server_runs_on(tmp_path):
    """A view's socket is on the page's own origin, which is this port."""
    with TestClient(app_for(tmp_path, port=9123)) as client:
        header = client.get("/views/aura/").headers[CSP_HEADER]
    assert "ws://127.0.0.1:9123" in header
    assert "ws://127.0.0.1:8765" not in header


# MARK: The root page


def test_the_root_opens_the_debug_page(tmp_path):
    with TestClient(app_for(tmp_path)) as client:
        response = client.get("/", follow_redirects=False)
    assert response.status_code in (302, 307)
    assert response.headers["location"] == "/test/"


def test_the_root_opens_a_look_when_the_debug_page_is_not_shipped(tmp_path, monkeypatch):
    """The installed app leaves web/test/ out (packaging/webdata.py, AG81)."""
    web = tmp_path / "web"
    (web / "views" / "kinetic").mkdir(parents=True)
    (web / "views" / "kinetic" / "index.html").write_text("<!doctype html><title>k</title>")
    monkeypatch.setattr(server, "WEB_DIR", web)
    with TestClient(app_for(tmp_path)) as client:
        response = client.get("/", follow_redirects=False)
        assert response.headers["location"] == "/views/kinetic/"
        assert client.get("/views/kinetic/").status_code == 200
        assert client.get("/test/").status_code == 404


def test_csp_follows_the_served_file_even_when_the_url_is_an_alias(tmp_path, monkeypatch):
    lookup = server.NoCacheStaticFiles.lookup_path

    def alias(self, path):
        # A case-insensitive mount and a second URL pointing to the same file.
        parts = Path(path).parts
        if parts[0].casefold() in {"views", "alias"}:
            path = str(Path("views", *parts[1:]))
        return lookup(self, path)

    monkeypatch.setattr(server.NoCacheStaticFiles, "lookup_path", alias)
    with TestClient(app_for(tmp_path, port=9123)) as client:
        for path in ("/Views/kinetic/", "/%56ieWs/kinetic/index.html", "/alias/kinetic/", "/%76iews%2Fkinetic/"):
            response = client.get(path)
            assert response.status_code == 200
            assert response.headers.get(CSP_HEADER) == view_csp("127.0.0.1", 9123), path
            cached = client.get(path, headers={"If-None-Match": response.headers["etag"]})
            assert cached.status_code == 304
            assert cached.headers.get(CSP_HEADER) == response.headers[CSP_HEADER]


def test_ipv6_loopback_has_no_invalid_csp_literals():
    for host in ("::1", "[::1]"):
        connect = directives(view_csp(host, 9123))["connect-src"]
        assert "'self'" in connect
        assert all("[" not in value for value in connect)

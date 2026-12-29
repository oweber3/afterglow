"""What the frozen backend bundles from web/ (packaging/webdata.py, AG81).

The installed app ships the web tree minus the development-only files, and
server.py serves exactly that copy: a file a look loads but the bundle leaves
out is a look that breaks only after install. These tests check the list
against the tree (no PyInstaller build needed).
"""
from __future__ import annotations

import importlib.util
import re
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
SPEC = Path(__file__).resolve().parent.parent / "packaging" / "afterglow-backend.spec"

# The development-only paths, as the spec's module lists them.
DEV_ONLY = (
    "test/index.html",
    "shared/logo/icon.ico",
    "shared/logo/icon.icns",
)


def load_webdata():
    path = WEB.parent / "packaging" / "webdata.py"
    spec = importlib.util.spec_from_file_location("afterglow_webdata", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


webdata = load_webdata()


def looks() -> list[str]:
    """Every look's folder under web/views (it has a page)."""
    return sorted(p.parent.name for p in (WEB / "views").glob("*/index.html"))


def test_the_bundle_leaves_out_the_development_test_page():
    bundled = webdata.bundled(WEB)
    assert "test/index.html" not in bundled
    assert [rel for rel in bundled if rel.startswith("test/")] == []
    # and the page really is there to be left out: the exclusion is not
    # passing because the folder went away
    assert (WEB / "test" / "index.html").is_file()


def test_the_bundle_leaves_out_the_app_icons_that_no_page_loads():
    bundled = webdata.bundled(WEB)
    for rel in ("shared/logo/icon.ico", "shared/logo/icon.icns"):
        assert rel not in bundled
        assert (WEB / rel).is_file(), f"{rel} is the build's input and stays in the repo"
    # the tray and the app's own pages read the PNGs and mark.svg from here
    for rel in ("shared/logo/logo-32.png", "shared/logo/mark.svg", "shared/logo/logo.svg"):
        assert rel in bundled


def test_the_bundle_leaves_out_nothing_else():
    """No look loses a file: the exact tree minus the development files."""
    everything = set(webdata.files(WEB))
    bundled = set(webdata.bundled(WEB))
    dropped = everything - bundled
    assert dropped <= set(DEV_ONLY), f"unexpected files left out: {sorted(dropped - set(DEV_ONLY))}"
    assert dropped == {rel for rel in DEV_ONLY if (WEB / rel).is_file()}


def test_every_look_is_in_the_bundle():
    assert len(looks()) >= 15, "every look has a page"
    bundled = set(webdata.bundled(WEB))
    for look in looks():
        folder = f"views/{look}"
        files = sorted(p.relative_to(WEB).as_posix() for p in (WEB / folder).rglob("*") if p.is_file())
        assert files, f"{folder} has files"
        missing = [rel for rel in files if rel not in bundled]
        assert missing == [], f"{look} would ship without {missing}"
        assert f"{folder}/index.html" in bundled


def test_the_data_entries_put_every_file_under_web():
    entries = webdata.datas(WEB)
    assert len(entries) == len(webdata.bundled(WEB))
    for source, dest in entries:
        rel = Path(source).relative_to(WEB).as_posix()
        assert Path(source).is_file(), source
        folders = Path(rel).parent.as_posix()
        assert dest == ("web" if folders == "." else f"web/{folders}"), f"{rel} -> {dest}"


def test_the_spec_bundles_through_the_web_file_list():
    """The spec must not go back to copying the whole tree."""
    source = SPEC.read_text(encoding="utf-8")
    assert "webdata.datas(WEB)" in source
    assert '(str(WEB), "web")' not in source


# MARK: What the pages load

SCHEME = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//|#)")
TEXT = {".html", ".css", ".js", ".mjs", ".json", ".svg"}


def references(text: str, suffix: str) -> list[str]:
    """The local files a page, stylesheet or module names."""
    if suffix == ".html":
        found = re.findall(r'(?:src|href)\s*=\s*"([^"]+)"', text)
    elif suffix == ".css":
        found = re.findall(r"url\(\s*\"?([^\"')]+)\"?\s*\)", text)
        found += re.findall(r'@import\s+"([^"]+)"', text)
    elif suffix in (".js", ".mjs"):
        found = re.findall(r'(?:from|import\s*\(?)\s*"([^"]+)"', text)
        found += re.findall(r'new URL\(\s*"([^"]+)"\s*,\s*import\.meta\.url\s*\)', text)
    else:
        found = []
    return [ref for ref in found if not SCHEME.match(ref)]


def test_every_file_a_look_loads_is_in_the_bundle():
    """Follow each page to what it loads: all of it must ship."""
    bundled = set(webdata.bundled(WEB))
    checked = 0
    for look in looks():
        start = f"views/{look}/index.html"
        seen: set[str] = set()
        queue = [start]
        while queue:
            rel = queue.pop()
            if rel in seen:
                continue
            seen.add(rel)
            path = WEB / rel
            assert path.is_file(), f"{start} loads {rel}, which does not exist"
            assert rel in bundled, f"{start} loads {rel}, which the installed app would not have"
            if path.suffix not in TEXT:
                continue  # a font or a picture: nothing to follow
            for ref in references(path.read_text(encoding="utf-8"), path.suffix):
                file = re.split(r"[?#]", ref, maxsplit=1)[0]
                if not file:
                    continue
                target = (path.parent / file).resolve()
                if not target.is_relative_to(WEB.resolve()):
                    continue  # something outside the web tree (never served)
                if target.is_dir():
                    continue  # a folder used as a base URL, not a file
                queue.append(target.relative_to(WEB.resolve()).as_posix())
        checked += 1
        assert len(seen) > 1, f"{start} links nothing?"
    assert checked == len(looks())


def test_the_view_preload_page_is_not_served_from_the_web_tree():
    """electron/viewpreload.js is the app's, not the site's: no page loads it."""
    for look in looks():
        text = (WEB / "views" / look / "index.html").read_text(encoding="utf-8")
        assert "viewpreload" not in text


def test_electron_logo_copy_excludes_build_icons_but_keeps_the_tray():
    import json
    from fnmatch import fnmatch

    config = json.loads((SPEC.parents[1] / "electron/package.json").read_text())
    logo = next(r for r in config["build"]["extraResources"] if r["to"] == "web/shared/logo")
    patterns = logo.get("filter", ["*"])
    copied = {p.name for p in (WEB / "shared/logo").iterdir()
              if any(fnmatch(p.name, pattern) for pattern in patterns)}
    assert "logo-32.png" in copied and "mark.svg" in copied
    assert not {"icon.ico", "icon.icns"} & copied


def test_installer_smoke_test_explicitly_requests_the_mock_feed():
    smoke = (SPEC.parent / "test-install.ps1").read_text(encoding="utf-8")
    assert 'AFTERGLOW_MOCK = "1"' in smoke
    assert 'AFTERGLOW_APP_STATE = $userCfg' in smoke

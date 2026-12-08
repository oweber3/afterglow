"""THIRD-PARTY-NOTICES.txt: every package Afterglow ships, with its license text.

The file is what a user of the installed app has, so it has to carry the licenses
themselves, not a list of links. These tests check it against the pins, and check the
generator that writes it (tools/build_notices.py):

  * every pinned Python package and every production npm package is listed, with the
    version that ships: the version in packaging/requirements-build*.txt or
    electron/package-lock.json, never whatever happens to be installed;
  * every entry reproduces at least one license file, in full, between its tildes;
  * the components that are not Python packages (CPython, OpenSSL and the other C
    libraries PyInstaller freezes, PyInstaller's runtime hooks), the components NumPy's
    and Pillow's wheels bundle (OpenBLAS, LAPACK, the GCC runtime, libjpeg-turbo), the
    Markdown license files the app's build used to drop, and Afterglow's own MIT text
    are all there;
  * the file is installed with the app (the frozen backend's spec and electron-builder's
    extraResources).

Nothing here needs node_modules or the pinned build environment: the npm side is read
from electron/package-lock.json, which is committed, and the Python side from the
requirements files. The last test runs the generator and either finds the committed file
up to date (in the pinned build environment) or finds it refusing to describe packages
that are not the pinned ones (everywhere else).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
NOTICES = ROOT / "THIRD-PARTY-NOTICES.txt"
GENERATOR = ROOT / "tools" / "build_notices.py"
LICENSES = ROOT / "licenses"
README = ROOT / "README.md"
LICENSE = ROOT / "LICENSE"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tools.build_notices as notices  # noqa: E402  (the generator, for its pins and lock)

# "  name version | license | source": the name may hold spaces, the version never does.
ENTRY = re.compile(r"^  (.+) \| (.+) \| (\S+)$")
BLOCK_OPEN = re.compile(r"^  ~~~ (.+) ~~~$")
BLOCK_CLOSE = "  ~~~"
# The two entries whose notices ship inside Electron's own LICENSES.chromium.html.
EXTERNAL = {"chromium", "node-js"}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def normal(name: str) -> str:
    """fastapi, FastAPI and fast_api are one package (as PyPI and npm compare them)."""
    return re.sub(r"[-_.]+", "-", name.strip()).lower()


def parse(text: str) -> tuple[list[dict], list[str]]:
    """Every entry with the license texts filed under it, and any text with no entry.

    A text opens with "  ~~~ name ~~~" and closes with "  ~~~"; the lines between are the
    license file, verbatim. A text that never closes is an error, not a miss.
    """
    entries: list[dict] = []
    loose: list[str] = []
    current: dict | None = None
    block: list[str] | None = None
    for line in text.splitlines():
        if block is None:
            opened = BLOCK_OPEN.match(line)
            if opened:
                block = []
                continue
            found = ENTRY.match(line)
            if found and not line.startswith("  - "):
                head, license_, url = found.groups()
                name, _, version = head.rpartition(" ")
                current = {
                    "name": name,
                    "version": version,
                    "license": license_,
                    "url": url,
                    "texts": [],
                    "note": "",
                }
                entries.append(current)
                continue
            if current is not None and line.startswith("    "):
                current["note"] += line.strip() + " "  # the wrapped note under the entry
            continue
        if line == BLOCK_CLOSE:
            (current["texts"] if current else loose).append("\n".join(block))
            block = None
        else:
            block.append(line)
    assert block is None, "a license text opens and never closes"
    return entries, loose


def listed() -> dict[str, dict]:
    entries, _ = parse(read(NOTICES))
    return {normal(entry["name"]): entry for entry in entries}


def locked_npm() -> list[dict]:
    """electron/package-lock.json's production packages, as npm ci installs them."""
    lock = json.loads(read(ROOT / "electron" / "package-lock.json"))
    found = {}
    for path, info in (lock.get("packages") or {}).items():
        if not path or info.get("dev") or info.get("devOptional") or info.get("optional"):
            continue
        if info.get("peer") or info.get("link"):
            continue
        name = path.rsplit("node_modules/", 1)[-1]
        found[(normal(name), info.get("version"))] = {"name": name, "version": info.get("version")}
    return sorted(found.values(), key=lambda item: (normal(item["name"]), item["version"]))


# --- the versions that ship -----------------------------------------------------------------


def test_every_pinned_python_package_is_listed_with_its_pinned_version():
    packages = listed()
    for key, package in notices.python_pins().items():
        assert key in packages, f"{package['name']} is pinned but not listed"
        assert packages[key]["version"] == package["version"], (
            f"{package['name']}: listed as {packages[key]['version']}, pinned at {package['version']}"
        )
        assert package["pinned_in"], f"{package['name']} has no file that pins it"


def test_every_npm_production_package_is_listed_with_its_locked_version():
    """No node_modules needed: the lock is committed and names what npm ci installs."""
    packages = listed()
    locked = locked_npm()
    assert locked, "electron/package-lock.json lists no production packages"
    for package in locked:
        key = normal(package["name"])
        assert key in packages, f"{package['name']} is in the lock but not listed"
        assert packages[key]["version"] == package["version"], (
            f"{package['name']}: listed as {packages[key]['version']}, locked at {package['version']}"
        )


def test_electron_is_listed_with_its_locked_version():
    lock = json.loads(read(ROOT / "electron" / "package-lock.json"))["packages"]
    electron = lock["node_modules/electron"]["version"]
    assert listed()["electron"]["version"] == electron


def test_the_generator_takes_versions_from_the_pins_not_from_this_machine():
    """Pins are the versions that ship; the dev env may be newer, and must not matter."""
    pins = notices.python_pins()
    assert pins["fastapi"]["version"] == "0.165.0"
    assert pins["numpy"]["version"] == "2.5.5"
    assert pins["winrt-runtime"]["version"] == "4.2.1"
    assert all(package["version"] for package in pins.values())
    assert "packaging/requirements-build.txt" in pins["fastapi"]["pinned_in"]


def test_the_generator_refuses_an_installed_version_that_is_not_the_pin():
    with pytest.raises(SystemExit) as refused:
        notices.check_pinned_version(
            "fastapi", "0.165.0", "0.165.2", ["packaging/requirements-build.txt"]
        )
    message = str(refused.value)
    assert "0.165.0" in message and "0.165.2" in message
    assert "pip install -r" in message, "the error has to say how to fix it"


def test_the_generator_refuses_a_package_it_cannot_read():
    with pytest.raises(SystemExit) as refused:
        notices.check_pinned_version("numpy", "2.5.5", None, ["packaging/requirements-build.txt"])
    assert "not installed" in str(refused.value)


def test_every_other_platforms_package_has_a_text_to_use():
    """One machine installs one platform's half: the rest has to come from licenses/."""
    windows = {notices.norm(name) for name, _ in notices.read_requirements(ROOT / "packaging" / "requirements-build.txt")}
    mac = {notices.norm(name) for name, _ in notices.read_requirements(ROOT / "packaging" / "requirements-build-mac.txt")}
    for key in windows ^ mac:
        assert key in notices.VENDORED_PY, f"{key} has no license text in licenses/ for the other platform"
        assert (LICENSES / notices.VENDORED_PY[key][2]).is_dir(), f"licenses/{key} is missing"


# --- the texts ------------------------------------------------------------------------------


def test_every_entry_reproduces_its_license_files():
    entries, loose = parse(read(NOTICES))
    assert loose, "Afterglow's own text (section 1) is expected before any entry"
    missing = []
    for entry in entries:
        if entry["texts"]:
            continue
        key = normal(entry["name"])
        # Two entries carry no text of their own, and both say why: Chromium and Node.js
        # ship theirs as Electron's LICENSES.chromium.html, and lazy-val publishes no
        # license file at all. Anything else has to reproduce a text.
        if key in EXTERNAL and "LICENSES.chromium.html" in entry["note"]:
            continue
        if "publishes no license file" in entry["note"]:
            continue
        missing.append(entry["name"])
    assert not missing, f"no license text for: {', '.join(missing)}"
    for entry in entries:
        for body in entry["texts"]:
            assert len(body) > 80, f"{entry['name']}: a license text of {len(body)} bytes is not a text"
    assert len(read(NOTICES)) > 150_000, "a file this small cannot hold the texts it claims"


def test_the_licenses_that_are_not_python_packages_are_there():
    text = read(NOTICES)
    for marker in (
        "PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2",  # CPython
        "Apache License",  # OpenSSL, and PyInstaller's runtime hooks
        "Jean-loup Gailly",  # zlib
        "Julian Seward",  # bzip2
        "Permission to use, copy, modify, and/or distribute this software",  # XZ Utils, 0BSD
        "May you do good and not evil",  # SQLite
        "Expat maintainers",
        "Anthony Green",  # libffi
        "Stefan Krah",  # mpdecimal
        "vcruntime140",  # the Microsoft runtime and where its terms are
        "LICENSE-APACHE",  # uvloop's two texts
    ):
        assert marker in text, marker


def test_the_components_numpy_and_pillow_bundle_are_covered():
    entries = listed()
    numpy = "\n".join(entries["numpy"]["texts"])
    pillow = "\n".join(entries["pillow"]["texts"])
    for marker in ("OpenBLAS", "LAPACK", "GCC RUNTIME LIBRARY EXCEPTION"):
        assert marker in numpy, marker
    for marker in ("libjpeg-turbo", "libwebp", "freetype", "OpenJPEG"):
        assert marker.lower() in pillow.lower(), marker


def test_the_markdown_license_files_are_reproduced():
    """graceful-fs and sax are Blue Oak, and their only license file is LICENSE.md."""
    entries = listed()
    for key in ("graceful-fs", "sax"):
        assert "Blue Oak Model License" in "\n".join(entries[key]["texts"]), key
    assert "The MIT License (MIT)" in "\n".join(entries["ms"]["texts"])


def test_the_apps_file_list_keeps_license_files():
    """The Markdown exclusion drops LICENSE.md; the patterns after it put them back."""
    patterns = json.loads(read(ROOT / "electron" / "package.json"))["build"]["files"]
    assert "!**/*.md" in patterns, "the exclusion this test is about"
    assert "**/LICENSE*" in patterns, "a pattern that re-includes license files, after the exclusion"
    assert patterns.index("**/LICENSE*") > patterns.index("!**/*.md"), "later patterns decide"


def test_afterglows_own_license_is_reproduced_in_full():
    _, loose = parse(read(NOTICES))
    license_text = read(LICENSE).strip()
    assert license_text in loose[0], "section 1 carries LICENSE, word for word"
    assert "Copyright (c) 2026 Owen Weber" in license_text


def test_electron_license_file_is_named_as_it_ships():
    text = read(NOTICES)
    assert "LICENSE.electron.txt" in text, "electron-builder renames Electron's LICENSE"
    assert "LICENSES.chromium.html" in text, "Chromium's notices ship with Electron"


def test_the_notices_keep_the_sections_the_generator_writes():
    text = read(NOTICES)
    for section in (
        "1. Afterglow",
        "2. The desktop app",
        "3. npm packages the app runs",
        "4. Fonts in the Settings window",
        "5. The bundled backend",
        "6. Python packages in the backend",
        "7. Build tooling",
        "8. Map data: GeoNames",
        "9. What ships, and how this file is made",
    ):
        assert section in text, section
    assert "GPL-2.0-or-later WITH Bootloader-exception" in text, "PyInstaller's bootloader"


def test_notices_carry_the_geonames_attribution_its_changes_and_its_links():
    from tools.build_places import ATTRIBUTION

    text = read(NOTICES)
    assert listed()["geonames"]["license"] == "CC-BY-4.0"
    assert " ".join(ATTRIBUTION.split()) in " ".join(text.split()), "the attribution build_places.py records"
    assert "CC BY 4.0" in text and "https://creativecommons.org/licenses/by/4.0/" in text
    for link in (
        "https://download.geonames.org/export/dump/readme.txt",
        "https://www.geonames.org/disclaimer.html",
    ):
        assert link in text, link
    for change in ("records filtered", "aliases added", "names:"):
        assert change in text, change


# --- how it ships ---------------------------------------------------------------------------


def test_the_notices_are_installed_with_the_app():
    spec = read(ROOT / "packaging" / "afterglow-backend.spec")
    assert 'NOTICES = ROOT / "THIRD-PARTY-NOTICES.txt"' in spec
    assert '(str(NOTICES), ".")' in spec, "the frozen backend bundles a copy"
    build = json.loads(read(ROOT / "electron" / "package.json"))["build"]
    copies = [resource for resource in build["extraResources"] if resource["to"] == "THIRD-PARTY-NOTICES.txt"]
    assert copies, "the installed app gets a copy (Windows resources\\, Mac Contents/Resources)"
    assert copies[0]["from"] == "../THIRD-PARTY-NOTICES.txt"


def test_the_repository_keeps_the_texts_a_machine_cannot_read():
    readme = read(LICENSES / "README.md")
    for folder in ("CPython", "OpenSSL", "zlib", "bzip2", "xz-utils", "sqlite", "expat", "libffi", "mpdecimal"):
        assert (LICENSES / folder).is_dir(), folder
        assert folder in readme, f"licenses/README.md does not say where {folder} came from"
    for folder in ("pyobjc", "uvloop", "winrt", "PyInstaller", "MSVC-runtime", "GeoNames"):
        assert (LICENSES / folder).is_dir(), folder


def test_license_is_mit_and_the_readme_says_so():
    license_text = read(LICENSE)
    assert license_text.startswith("MIT License")
    assert "Copyright (c) 2026 Owen Weber" in license_text
    assert "WITHOUT WARRANTY OF ANY KIND" in license_text
    readme = read(README)
    assert "\n## License\n" in readme, "README has a License section"
    section = readme.split("\n## License\n", 1)[1]
    assert "MIT" in section
    for name in ("LICENSE", "THIRD-PARTY-NOTICES.txt", "licenses/", "LICENSES.chromium.html"):
        assert name in section, name


def test_the_generator_either_writes_this_file_or_refuses_an_unpinned_environment(tmp_path):
    """Two honest outcomes, and no third one.

    Run from the pinned build environment (packaging/requirements-build.txt installed, npm
    ci run), the generator must write this exact file: that is what "up to date" means. Run
    anywhere else it must stop with one of its documented refusals, not write a file that
    pairs the pinned names with some other version's texts.
    """
    out = tmp_path / "THIRD-PARTY-NOTICES.txt"
    result = subprocess.run(
        [sys.executable, str(GENERATOR), "--out", str(out)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=300,
    )
    if result.returncode == 0:
        assert read(out) == read(NOTICES), "the generator is out of date: run it and commit the result"
        return
    message = result.stderr or result.stdout
    assert "pip install -r" in message or "npm ci in electron/" in message, message

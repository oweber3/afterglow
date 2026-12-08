"""THIRD-PARTY-NOTICES.txt: every package Afterglow ships, with its license text.

The file is what a user of the installed app has, so it has to carry the licenses
themselves, not a list of links. Afterglow ships a Windows build and two Mac builds, and
they do not carry the same third-party code: the wheels of NumPy and Pillow differ per
platform, and so do the C libraries the two CPythons link. These tests check the file
against the pins, per platform:

  * every pinned Python package is listed with the version that ships, and its texts
    cover every platform that installs it: an unlabelled file is the same everywhere,
    and a [Windows] / [macOS] file covers only that platform;
  * the two packages whose platforms genuinely differ (NumPy, Pillow) carry a text for
    each, and the texts differ;
  * every license file a wheel declares (License-File) is reproduced, dragon4's included,
    which the old name-only rule dropped;
  * the C libraries' versions are the ones licenses/CPython/externals.json records for
    the pinned CPython, and XZ Utils is the public-domain one of the release CPython
    builds rather than a later, differently licensed text;
  * the web views' license files (Lucide and Feather, Stanza) and the LaTeX Project
    Public License TeX Gyre Heros points at are reproduced in full;
  * every text in licenses/ and in web/ is in the file, and every pinned package, npm
    package and section is there too;
  * the file is installed with the app (the frozen backend's spec and electron-builder's
    extraResources).

Nothing here needs network: the npm side is read from electron/package-lock.json, and the
generator's own tests use a synthetic wheel. The last two tests compare the file against
what the generator writes, and check every declared wheel license file; both need the
pinned wheels in the generator's cache (or electron/node_modules), and say so and skip
where they are not, which is the case on a fresh checkout and on CI.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
NOTICES = ROOT / "THIRD-PARTY-NOTICES.txt"
GENERATOR = ROOT / "tools" / "build_notices.py"
LICENSES = ROOT / "licenses"
WEB = ROOT / "web"
README = ROOT / "README.md"
LICENSE = ROOT / "LICENSE"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tools.build_notices as notices  # noqa: E402  (the generator, for its pins and lock)

# "  name version | license | source": the name may hold spaces, the version never does.
ENTRY = re.compile(r"^  (.+) \| (.+) \| (\S+)$")
BLOCK_OPEN = re.compile(r"^  ~~~ (.+) ~~~$")
BLOCK_CLOSE = "  ~~~"
# A license file one platform carries and another does not is fenced as
# "~~~ [Windows] name ~~~" or "~~~ [macOS] name ~~~"; the rest are the same everywhere.
PLATFORM_LABEL = re.compile(r"^\[([^\]]+)\] (.+)$")
# The two entries whose notices ship inside Electron's own LICENSES.chromium.html.
EXTERNAL = {"chromium", "node-js"}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def normal(name: str) -> str:
    """fastapi, FastAPI and fast_api are one package (as PyPI and npm compare them)."""
    return re.sub(r"[-_.]+", " ", name.strip()).strip().lower().replace(" ", "-")


def parse(text: str) -> tuple[list[dict], list[str]]:
    """Every entry with the license texts filed under it, and any text with no entry.

    A text opens with "  ~~~ name ~~~" and closes with "  ~~~"; the lines between are the
    license file, verbatim, and the name says which platform's copy it is where that
    matters. A text that never closes is an error, not a miss.
    """
    entries: list[dict] = []
    loose: list[str] = []
    current: dict | None = None
    block: list[str] | None = None
    label = ""
    # Split on newlines alone: a form feed inside a license text is a page break, not a
    # line, and str.splitlines() would turn it into one and lose it.
    for line in text.split("\n"):
        if block is not None:
            if line == BLOCK_CLOSE:
                target = current["texts"] if current is not None else loose
                found = PLATFORM_LABEL.match(label)
                platform, name = (found.group(1), found.group(2)) if found else (None, label)
                target.append((platform, name, "\n".join(block)))
                block = None
            else:
                block.append(line)
            continue
        opened = BLOCK_OPEN.match(line)
        if opened:
            block = []
            label = opened.group(1)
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
    assert block is None, f"a license text opens and never closes: {label}"
    return entries, loose


def listed() -> dict[str, dict]:
    entries, _ = parse(read(NOTICES))
    return {normal(entry["name"]): entry for entry in entries}


def bodies(entry: dict, platform: str | None = None) -> list[str]:
    """The texts filed under an entry: all of them, or one platform's and the shared ones."""
    return [
        body
        for label_platform, _, body in entry["texts"]
        if platform is None or label_platform in (None, platform)
    ]


def labels(entry: dict) -> list[str]:
    return [name for _, name, _ in entry["texts"]]


def platforms_covered(entry: dict) -> set[str]:
    """Which platforms the entry has a text for; "*" is a text that is the same on both."""
    return {platform or "*" for platform, _, _ in entry["texts"]}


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


def pinned_wheels() -> list[tuple[object, dict]]:
    """(target, package) for every wheel the notices are built from, or a skip."""
    if not notices.EXTERNALS.is_file():
        pytest.skip("licenses/CPython/externals.json is missing: run the generator once")
    wanted = [
        (target, package)
        for _, package in sorted(notices.python_pins().items())
        for target in package["targets"]
    ]
    missing = [
        f"{package['name']} {package['version']} for {target.label}"
        for target, package in wanted
        if notices.cached_wheel(target, package["name"], package["version"]) is None
    ]
    if missing:
        pytest.skip(
            "the pinned wheels are not in the generator's wheel cache "
            f"({notices.wheel_cache()}), which needs network to fill: "
            f"{len(missing)} missing, for example {missing[0]}. Run "
            "python tools/build_notices.py once (see its docstring)."
        )
    return wanted


# --- the versions that ship -----------------------------------------------------------------


def test_every_pinned_python_package_is_listed_with_its_pinned_version():
    packages = listed()
    for key, package in notices.python_pins().items():
        assert key in packages, f"{package['name']} is pinned but not listed"
        assert packages[key]["version"] == package["version"], (
            f"{package['name']}: listed as {packages[key]['version']}, pinned at {package['version']}"
        )
        assert package["pinned_in"], f"{package['name']} has no file that pins it"


def test_every_pinned_package_has_a_license_text_for_each_platform_that_ships_it():
    """One machine's wheels are not the other's: each platform needs its own coverage."""
    packages = listed()
    for key, package in notices.python_pins().items():
        entry = packages[key]
        covered = platforms_covered(entry)
        if "*" in covered:
            continue  # the same files on every platform
        for target in package["targets"]:
            assert target.platform in covered, (
                f"{package['name']} {package['version']} ships on {target.platform} "
                f"({target.requirements}) but the notices only carry {sorted(covered)}"
            )


def test_the_packages_whose_wheels_differ_carry_a_text_for_each_platform():
    """The review's case: Pillow's macOS wheel links X11 and its Windows one does not."""
    packages = listed()
    for key in ("numpy", "pillow"):
        entry = packages[key]
        assert "[Windows]" in entry["note"], key
        found = {platform for platform, _, _ in entry["texts"] if platform}
        assert found == {"Windows", "macOS"}, f"{key}: {sorted(found)}"
        windows = "\n".join(bodies(entry, "Windows"))
        macos = "\n".join(bodies(entry, "macOS"))
        assert windows != macos, f"{key}: the two platforms' texts are the same"
        assert "licenses/LICENSE" in " ".join(labels(entry)), key

    pillow = packages["pillow"]
    windows = "\n".join(bodies(pillow, "Windows")).lower()
    macos = "\n".join(bodies(pillow, "macOS")).lower()
    # Pillow's macOS builds link X11; the wheel's text names XCB, XAU and XDMCP, and the
    # Windows one does not.
    for library in ("xcb", "xau", "xdmcp"):
        assert library in macos, f"Pillow's macOS text should name {library}"
    assert "xcb" not in windows, "Pillow's Windows text should not name XCB"
    assert "freetype" in windows and "libjpeg-turbo" in windows, "the Windows bundle"

    numpy = packages["numpy"]
    assert "OpenBLAS" in "\n".join(bodies(numpy, "Windows"))
    assert "OpenBLAS" in "\n".join(bodies(numpy, "macOS"))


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


def test_the_generator_knows_which_platform_installs_each_package():
    pins = notices.python_pins()
    windows = {target.platform for target in pins["winrt-windows-media-control"]["targets"]}
    mac = {target.platform for target in pins["pyobjc-core"]["targets"]}
    both = {target.platform for target in pins["numpy"]["targets"]}
    assert windows == {"Windows"}
    assert mac == {"macOS"}
    assert both == {"Windows", "macOS"}
    # Both Mac builds are covered, not just the Apple Silicon one.
    assert len(pins["numpy"]["targets"]) == 3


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
        for _, name, body in entry["texts"]:
            assert len(body) > 80, f"{entry['name']}: {name} is {len(body)} bytes, not a text"
    assert len(read(NOTICES)) > 150_000, "a file this small cannot hold the texts it claims"


def test_the_licenses_that_are_not_python_packages_are_there():
    text = read(NOTICES)
    for marker in (
        "PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2",  # CPython
        "Apache License",  # OpenSSL, and PyInstaller's runtime hooks
        "Jean-loup Gailly",  # zlib
        "Julian Seward",  # bzip2
        "May you do good and not evil",  # SQLite
        "Expat maintainers",
        "Anthony Green",  # libffi
        "Stefan Krah",  # mpdecimal
        "vcruntime140",  # the Microsoft runtime and where its terms are
        "LICENSE-APACHE",  # uvloop's two texts
    ):
        assert marker in text, marker


def test_every_declared_wheel_license_file_is_reproduced():
    """NumPy declares dragon4_LICENSE.txt, which starts with neither LICENSE nor COPYING.

    The rule is now the wheel's own metadata (License-File) plus everything under
    *.dist-info/licenses/, so a package cannot declare a text and have it dropped.
    """
    packages = listed()
    for target, package in pinned_wheels():
        wheel = notices.cached_wheel(target, package["name"], package["version"])
        assert wheel is not None  # pinned_wheels() checked
        message, files = notices.wheel_texts(wheel)
        installed = bodies(packages[notices.norm(package["name"])], target.platform)
        reproduced = "\n".join(installed)
        for value in message.get_all("License-File") or []:
            label = "licenses/" + value.strip()
            text = next((body for name, body in files if name == label), None)
            if text is None:  # another file already carries the same text
                continue
            assert text in reproduced, (
                f"{package['name']} {package['version']} ({target.label}) declares {value!r}, "
                "and the notices do not carry its text"
            )

    numpy = packages["numpy"]
    dragon4 = "licenses/numpy/_core/src/multiarray/dragon4_LICENSE.txt"
    windows = {name: body for platform, name, body in numpy["texts"] if platform in (None, "Windows")}
    assert dragon4 in windows, f"dragon4's license file is missing: {sorted(windows)[:3]}"
    assert "dragon4" in windows[dragon4].lower()


def test_the_notices_carry_every_text_in_licenses_and_the_web_views():
    """A text added to licenses/ or web/ without regenerating the file is stale."""
    text = read(NOTICES)
    checked = 0
    for folder in (LICENSES, WEB):
        for path in sorted(folder.rglob("*")):
            if not path.is_file():
                continue
            if path.name == "README.md" or path.suffix.lower() == ".json":
                continue
            if not re.search(r"LICEN[CS]E|COPYING|NOTICE|OFL|LPPL", path.name, re.I):
                continue
            body = read(path).strip("\n")
            if len(body) < 80:
                continue
            assert body in text, f"{path.relative_to(ROOT)} is not reproduced in the notices"
            checked += 1
    assert checked >= 12, f"only {checked} license texts found in licenses/ and web/"


def test_the_web_views_licenses_are_there():
    text = read(NOTICES)
    for path in (
        WEB / "shared" / "icons" / "LICENSE",
        WEB / "shared" / "third-party" / "stanza-LICENSE.txt",
        LICENSES / "LPPL-1.3c.txt",
    ):
        assert read(path).strip("\n") in text, path
    assert "Lucide" in text and "Feather" in text
    assert "ISC AND MIT" in text
    assert "Stanza" in text and "https://github.com/Rayhanson-Git/stanza" in text
    # TeX Gyre Heros is the font the GUST notice and the LPPL text belong to.
    tex_gyre = listed()["tex-gyre-heros"]
    assert tex_gyre["license"] == "LPPL-1.3c"
    assert "GUST-FONT-LICENSE.txt" in labels(tex_gyre)
    assert "LPPL-1.3c.txt" in labels(tex_gyre)


def test_the_markdown_license_files_are_reproduced():
    """graceful-fs and sax are Blue Oak, and their only license file is LICENSE.md."""
    entries = listed()
    for key in ("graceful-fs", "sax"):
        assert "Blue Oak Model License" in "\n".join(bodies(entries[key])), key
    assert "The MIT License (MIT)" in "\n".join(bodies(entries["ms"]))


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
        "5. Icons and ported styles in the web views",
        "6. The bundled backend",
        "6.1 Windows",
        "6.2 macOS",
        "7. Python packages in the backend",
        "8. Build tooling",
        "9. Map data: GeoNames",
        "10. What ships, and how this file is made",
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


# --- the C libraries CPython links ----------------------------------------------------------


def test_the_c_library_versions_are_the_ones_cpython_links():
    """The recorded versions, per platform, are what the notices print."""
    recorded = notices.externals()
    assert recorded["cpython"] == notices.CPYTHON
    packages = listed()
    # OpenSSL and libffi ship on both platforms at the same version; XZ does not, and
    # `listed()` keeps the last entry (the Mac one), so its versions are checked per
    # section below.
    for key in ("openssl", "libffi"):
        name = notices.RUNTIME[key][0]
        assert packages[normal(name)]["version"] == recorded["windows"][key]
        assert recorded["macos"].get(key, recorded["windows"][key]) == recorded["windows"][key]
    # One section per platform, and each says its own version.
    windows = read(NOTICES).split("6.1 Windows", 1)[1].split("6.2 macOS", 1)[0]
    macos = read(NOTICES).split("6.2 macOS", 1)[1].split("7. Python packages", 1)[0]
    assert f"XZ Utils {recorded['windows']['xz']}" in windows
    assert f"XZ Utils {recorded['macos']['xz']}" in macos
    assert f"libffi {recorded['windows']['libffi']}" in windows
    # macOS links the SDK's zlib, bzip2 and libffi, so its section lists no entry for them.
    for key in ("zlib", "bzip2", "libffi"):
        entry_line = f"  {notices.RUNTIME[key][0]} {recorded['windows'][key]} |"
        assert entry_line in windows, entry_line
        assert entry_line not in macos, f"{key} is not bundled on macOS: {entry_line}"


def test_the_xz_text_is_the_public_domain_one_of_the_release_cpython_builds():
    """P2: 5.6.2's 0BSD text was filed under 0BSD for a build that uses 5.2.5."""
    entry = listed()["xz-utils"]
    assert entry["license"] == "public domain", entry["license"]
    body = "\n".join(bodies(entry))
    assert "liblzma is in the public domain" in body
    assert "BSD Zero Clause" not in body
    copying = read(LICENSES / "xz-utils" / "COPYING")
    assert "liblzma is in the public domain" in copying
    assert "0BSD" not in copying and "BSD Zero Clause" not in copying
    assert notices.externals()["windows"]["xz"] == "5.2.5"


def test_the_records_provenance_names_the_cpython_sources():
    data = notices.externals()
    provenance = " ".join(data["_provenance"])
    for url in (
        f"v{notices.CPYTHON}/PCbuild/get_externals.bat",
        f"v{notices.CPYTHON}/Mac/BuildScript/build-installer.py",
        f"v{notices.CPYTHON}/Modules/expat/expat.h",
    ):
        assert url in provenance, url
    assert "--refresh-externals" in provenance, "how to regenerate it"
    readme = read(LICENSES / "README.md")
    for name in ("CPython/externals.json", "LPPL-1.3c.txt", "xz-utils/COPYING", "pyobjc/LICENSE.txt"):
        assert name in readme, name


def test_the_release_workflow_pins_the_python_the_notices_assume():
    """The notices name CPython 3.12.10's libraries: the builds must freeze 3.12.10."""
    text = read(ROOT / ".github" / "workflows" / "release.yml")
    pins = re.findall(r'python-version: "([^"]+)"', text)
    assert pins, "release.yml installs no Python at all?"
    assert set(pins) == {notices.CPYTHON}, (
        f"release.yml pins {sorted(set(pins))}, and the notices describe {notices.CPYTHON}"
    )
    assert pins.count(notices.CPYTHON) == 3, "build-windows, build-mac and build-mac-intel"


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
    for folder in ("pyobjc", "PyInstaller", "MSVC-runtime", "GeoNames"):
        assert (LICENSES / folder).is_dir(), folder
    assert (LICENSES / "LPPL-1.3c.txt").is_file()
    assert (LICENSES / "CPython" / "externals.json").is_file()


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


# --- the generator --------------------------------------------------------------------------


def synth_wheel(path: Path, *, declare: list[str], carry: dict[str, str]) -> Path:
    """A wheel with the metadata license fields and the files a test asks for."""
    metadata = [
        "Metadata-Version: 2.4",
        "Name: example",
        "Version: 1.0",
        "License-Expression: MIT",
        "Project-URL: Source, https://example.com/example",
    ]
    metadata += [f"License-File: {value}" for value in declare]
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("example-1.0.dist-info/METADATA", "\n".join(metadata) + "\n")
        archive.writestr("example/__init__.py", "")
        for name, body in carry.items():
            archive.writestr(f"example-1.0.dist-info/licenses/{name}", body)
    return path


def test_the_generator_takes_the_license_files_a_wheel_declares(tmp_path):
    """The declared list counts even when the file's name matches no license pattern."""
    wheel = synth_wheel(
        tmp_path / "example-1.0-py3-none-any.whl",
        declare=["LICENSE", "vendor/dragon4_LICENSE.txt"],
        carry={
            "LICENSE": "The MIT License\n\n" + "x" * 200,
            "vendor/dragon4_LICENSE.txt": "Copyright (c) dragon4 authors\n" + "y" * 200,
        },
    )
    message, files = notices.wheel_texts(wheel)
    assert notices.license_of(message) == "MIT"
    assert notices.url_of(message) == "https://example.com/example"
    found = dict(files)
    assert "licenses/vendor/dragon4_LICENSE.txt" in found, sorted(found)
    assert "dragon4 authors" in found["licenses/vendor/dragon4_LICENSE.txt"]


def test_the_generator_refuses_a_wheel_that_drops_a_declared_license_file(tmp_path):
    wheel = synth_wheel(
        tmp_path / "example-1.0-py3-none-any.whl",
        declare=["LICENSE", "vendor/missing_LICENSE.txt"],
        carry={"LICENSE": "The MIT License\n\n" + "x" * 200},
    )
    with pytest.raises(SystemExit) as refused:
        notices.wheel_texts(wheel)
    message = str(refused.value)
    assert "missing_LICENSE.txt" in message and "declares" in message


def test_the_generator_labels_only_the_files_that_differ():
    shared = ("licenses/COPYING", "the same text")
    per_platform = {target.key: [shared] for target in notices.TARGETS}
    files, differing = notices.split_by_platform(per_platform)
    assert files == [shared] and differing == [], "identical everywhere: printed once"

    # The two Mac builds carry the same text; Windows carries a different one.
    for target in notices.TARGETS:
        body = "the Windows text" if target.platform == "Windows" else "the macOS text"
        per_platform[target.key] = [shared, ("licenses/LICENSE", body)]
    files, differing = notices.split_by_platform(per_platform)
    assert files == [shared], "the shared file is not repeated per platform"
    assert [label for label, _, _ in differing] == ["Windows", "macOS"]
    assert differing[0][2] == "the Windows text"


def test_the_generator_writes_this_file_where_its_inputs_are_there(tmp_path):
    """Byte for byte, where the pinned wheels and node_modules are; a skip where not.

    The wheel cache is filled by running the generator once with network (see its
    docstring); tests never download. There is no pinned virtualenv any more: the versions
    come from the pins and the texts from the wheels, so a dev environment that happens to
    have newer packages changes nothing.
    """
    out = tmp_path / "THIRD-PARTY-NOTICES.txt"
    result = subprocess.run(
        [sys.executable, str(GENERATOR), "--offline", "--out", str(out)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=600,
    )
    if result.returncode != 0:
        message = result.stderr or result.stdout
        if "is not in the wheel cache" in message:
            pytest.skip(
                "the pinned wheels are not cached here, and tests do not download: run "
                "python tools/build_notices.py once with network. " + message.strip().splitlines()[-1]
            )
        if "npm ci in electron/" in message:
            pytest.skip("electron/node_modules is missing here: run npm ci in electron/")
        raise AssertionError(message)
    assert read(out) == read(NOTICES), "the generator is out of date: run it and commit the result"

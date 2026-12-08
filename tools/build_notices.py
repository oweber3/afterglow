"""Build THIRD-PARTY-NOTICES.txt: the software Afterglow ships that isn't ours.

    .venv\\Scripts\\python tools\\build_notices.py            writes THIRD-PARTY-NOTICES.txt
    .venv\\Scripts\\python tools\\build_notices.py --out -    prints it instead

Reads, and never downloads:
  requirements.txt                      what the backend imports at run time
  packaging/requirements-build.txt      the pinned Windows build (what the installer ships)
  packaging/requirements-build-mac.txt  the pinned Mac build
  electron/package.json                 the app's npm packages, and Electron itself
  tools/build_places.py                 GeoNames' attribution for the Map view's place data

Licenses come from the installed distributions (importlib.metadata: License-Expression,
License, and the license classifiers) and from each npm package's package.json and
license file. A package this machine has not installed (the other platform's build:
winrt-* here, PyObjC and uvloop on a Mac, and PyInstaller's own tooling) uses KNOWN_PY,
so the file covers both installers whichever machine generated it.

The output is deterministic: no dates, Python versions only from the pins, entries
sorted by name. tests/test_notices.py fails when a dependency from those files is not
listed, so a new package cannot ship without its notice.
"""
from __future__ import annotations

import argparse
import importlib.metadata
import json
import re
import sys
import textwrap
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / "THIRD-PARTY-NOTICES.txt"
ELECTRON = REPO / "electron"

REQUIREMENT_FILES = (
    "requirements.txt",
    "packaging/requirements-build.txt",
    "packaging/requirements-build-mac.txt",
)

# PyInstaller and its own dependencies: they run on the machine that builds the app.
# Only PyInstaller's bootloader is compiled into what ships (section 6).
BUILD_ONLY = {
    "altgraph",
    "macholib",
    "packaging",
    "pefile",
    "pyinstaller",
    "pyinstaller-hooks-contrib",
    "pywin32-ctypes",
    "setuptools",
}

# What a frozen CPython carries in its folder: the interpreter and the libraries it
# links for TLS, compression, SQLite and FFI. File names differ between Python builds;
# the licenses cover whatever a given build brings. Windows' own DLLs are not copied.
RUNTIME = (
    ("CPython", "PSF-2.0", "https://github.com/python/cpython"),
    ("OpenSSL", "Apache-2.0", "https://www.openssl.org"),
    ("zlib", "Zlib", "https://zlib.net"),
    ("bzip2", "bzip2-1.0.6", "https://sourceware.org/bzip2/"),
    ("XZ-Utils", "0BSD", "https://tukaani.org/xz/"),
    ("SQLite", "public domain", "https://sqlite.org"),
    ("Expat", "MIT", "https://libexpat.github.io"),
    ("libffi", "MIT", "https://github.com/libffi/libffi"),
    ("mpdecimal", "BSD-2-Clause", "https://www.bytereef.org/mpdecimal/"),
    ("MSVC-runtime", "Microsoft redistributable", "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist"),
)

# Licenses of the packages a given machine may not have installed, checked against each
# project's own license file. Keep this in step with packaging/requirements-build*.txt.
KNOWN_PY = {
    "altgraph": ("MIT", "https://github.com/ronaldoussoren/altgraph"),
    "comtypes": ("MIT", "https://github.com/enthought/comtypes"),
    "macholib": ("MIT", "https://github.com/ronaldoussoren/macholib"),
    "pefile": ("MIT", "https://github.com/erocarrera/pefile"),
    "pycaw": ("MIT", "https://github.com/AndreMiras/pycaw"),
    "pyinstaller": ("GPL-2.0-or-later WITH Bootloader-exception", "https://pyinstaller.org"),
    "pyinstaller-hooks-contrib": (
        "GPL-2.0-or-later (some hooks Apache-2.0)",
        "https://github.com/pyinstaller/pyinstaller-hooks-contrib",
    ),
    "pyobjc-core": ("MIT", "https://github.com/ronaldoussoren/pyobjc"),
    "pyobjc-framework-Cocoa": ("MIT", "https://github.com/ronaldoussoren/pyobjc"),
    "pyobjc-framework-Quartz": ("MIT", "https://github.com/ronaldoussoren/pyobjc"),
    "pywin32-ctypes": ("BSD-3-Clause", "https://github.com/enthought/pywin32-ctypes"),
    "setuptools": ("MIT", "https://github.com/pypa/setuptools"),
    "uvloop": ("MIT OR Apache-2.0", "https://github.com/MagicStack/uvloop"),
    "winrt-runtime": ("MIT", "https://github.com/pywinrt/pywinrt"),
    "winrt-Windows.Foundation": ("MIT", "https://github.com/pywinrt/pywinrt"),
    "winrt-Windows.Foundation.Collections": ("MIT", "https://github.com/pywinrt/pywinrt"),
    "winrt-Windows.Media.Control": ("MIT", "https://github.com/pywinrt/pywinrt"),
    "winrt-Windows.Storage.Streams": ("MIT", "https://github.com/pywinrt/pywinrt"),
}

# The app's npm dependencies, for a checkout where npm install has not run yet.
KNOWN_NPM = {
    "electron-updater": ("MIT", "https://github.com/electron-userland/electron-builder"),
}

# Shipped by Electron: the app runs on them, electron/package.json only names Electron.
NPM_RUNTIME = (
    ("Chromium", "BSD-3-Clause", "https://www.chromium.org"),
    ("Node.js", "MIT", "https://nodejs.org"),
)

# PyPI license classifiers, where a distribution has no License-Expression.
CLASSIFIERS = {
    "License :: OSI Approved :: MIT License": "MIT",
    "License :: OSI Approved :: BSD License": "BSD-3-Clause",
    "License :: OSI Approved :: Apache Software License": "Apache-2.0",
    "License :: OSI Approved :: Python Software Foundation License": "PSF-2.0",
    "License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "License :: OSI Approved :: ISC License (ISCL)": "ISC",
    "License :: OSI Approved :: GNU General Public License v2 (GPLv2)": "GPL-2.0-only",
    "License :: OSI Approved :: GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
    "License :: OSI Approved :: GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
}

# The free-form License field some distributions still use (lower case, as written).
LICENSE_FIELDS = {
    "mit": "MIT",
    "mit license": "MIT",
    "mit-cmu": "MIT-CMU",
    "bsd": "BSD-3-Clause",
    "bsd 3-clause": "BSD-3-Clause",
    "bsd-3-clause": "BSD-3-Clause",
    "bsd license": "BSD-3-Clause",
    "apache 2.0": "Apache-2.0",
    "apache-2.0": "Apache-2.0",
    "apache software license": "Apache-2.0",
    "mpl-2.0": "MPL-2.0",
    "mpl 2.0": "MPL-2.0",
    "psf-2.0": "PSF-2.0",
    "isc": "ISC",
}

LICENSE_FILE = re.compile(r"^(LICEN[CS]E|COPYING|NOTICE)", re.IGNORECASE)
# A copyright line, not any line that happens to start with the word: license texts
# also say "copyright notice", "copyright in it" and "copyright law".
COPYRIGHT = re.compile(
    r"^(copyright(?!\s+(in|law|notice|holder|owner|interest|statements?|and related))|\(c\)|©)",
    re.IGNORECASE,
)
WIDTH = 78


def norm(name: str) -> str:
    """The same name however it is spelled: winrt-Windows.Media.Control, fastapi, PyYAML."""
    return re.sub(r"[-_.]+", "-", name.strip()).strip("-").lower()


KNOWN_PY = {norm(name): value for name, value in KNOWN_PY.items()}
KNOWN_NPM = {norm(name): value for name, value in KNOWN_NPM.items()}


def paragraph(stream: list[str], text: str) -> None:
    if stream and stream[-1] != "":
        stream.append("")
    stream.extend(textwrap.wrap(text, WIDTH, break_long_words=False, break_on_hyphens=False))
    stream.append("")


def heading(stream: list[str], title: str) -> None:
    if stream and stream[-1] != "":
        stream.append("")
    stream.append(title)
    stream.append("=" * len(title) if not title[0].isdigit() else "-" * len(title))
    stream.append("")


def entry(stream: list[str], name: str, version: str, license_: str, url: str, notice: str | None = None) -> None:
    if not license_ or not url:
        raise SystemExit(f"{name}: no license or no source URL; add it to KNOWN_PY or KNOWN_NPM")
    stream.append(f"  {name} {version or '-'} | {license_} | {url}")
    if notice:
        stream.append(f"    {notice}")


def unwrap(text: str, limit: int = 160) -> str:
    return re.sub(r"\s+", " ", text).strip()[:limit].strip()


def copyright_line(text: str) -> str | None:
    """The first line of a license file that is a copyright notice, if it has one."""
    for line in text.splitlines()[:60]:
        line = unwrap(line)
        if COPYRIGHT.match(line):
            return line
    return None


def read_license_file(path: Path) -> str | None:
    try:
        return copyright_line(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None


# --- Python: what the packaged backend ships ------------------------------------------------


def read_requirements(path: Path) -> list[tuple[str, str]]:
    """(name, pinned version or "") for each requirement, in file order."""
    found = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or line.startswith("-"):
            continue  # "-r requirements.txt" and other pip options
        spec = line.split(";", 1)[0].strip()  # drop the environment marker
        spec = re.sub(r"\[[^\]]*\]", "", spec)  # uvicorn[standard] == uvicorn
        match = re.match(r"([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:==\s*([^\s,]+))?", spec)
        if match:
            found.append((match.group(1), match.group(2) or ""))
    return found


def python_packages() -> dict[str, dict]:
    """Every package the backend runs on or is built with, keyed by normalised name."""
    packages: dict[str, dict] = {}
    for relative in REQUIREMENT_FILES:
        for name, version in read_requirements(REPO / relative):
            key = norm(name)
            package = packages.setdefault(key, {"name": name, "version": "", "pins": []})
            package["pins"].append(relative)
            if version and not package["version"]:
                package["version"] = version
    for key, package in packages.items():
        license_, url = KNOWN_PY.get(key, ("", ""))
        notice = None
        try:
            distribution = importlib.metadata.distribution(package["name"])
        except importlib.metadata.PackageNotFoundError:
            distribution = None  # the other platform's build, or PyInstaller's tooling
        if distribution is not None:
            package["name"] = distribution.metadata["Name"] or package["name"]
            license_ = license_of(distribution) or license_
            url = url_of(distribution) or url
            notice = copyright_of(distribution)
        package.update(license=license_, url=url, notice=notice)
    return packages


def license_of(distribution: importlib.metadata.Distribution) -> str:
    metadata = distribution.metadata
    expression = (metadata.get("License-Expression") or "").strip()
    if expression:
        return expression
    for classifier in metadata.get_all("Classifier") or []:
        if classifier in CLASSIFIERS:
            return CLASSIFIERS[classifier]
    text = (metadata.get("License") or "").strip()
    if text:
        return LICENSE_FIELDS.get(text.splitlines()[0].strip().lower(), unwrap(text.splitlines()[0], 60))
    return ""


def url_of(distribution: importlib.metadata.Distribution) -> str:
    metadata = distribution.metadata
    best = ""
    for value in metadata.get_all("Project-URL") or []:
        label, _, url = value.partition(",")
        label, url = label.strip().lower(), url.strip()
        if not url:
            continue
        if any(word in label for word in ("source", "repository", "homepage", "code")):
            return url
        best = best or url
    return best or (metadata.get("Home-page") or "").strip()


def copyright_of(distribution: importlib.metadata.Distribution) -> str | None:
    for file in distribution.files or []:
        if not LICENSE_FILE.match(Path(str(file)).name):
            continue
        try:
            notice = read_license_file(Path(distribution.locate_file(file)))
        except (OSError, ValueError):
            notice = None
        if notice:
            return notice
    return None


# --- npm: the app's own packages ------------------------------------------------------------


def npm_package_json(directory: Path) -> dict:
    return json.loads((directory / "package.json").read_text(encoding="utf-8"))


def npm_license(package: dict) -> str:
    license_ = package.get("license")
    if isinstance(license_, dict):
        license_ = license_.get("type")
    if not license_:
        licenses = package.get("licenses")
        if isinstance(licenses, list) and licenses:
            license_ = licenses[0].get("type") if isinstance(licenses[0], dict) else licenses[0]
        elif isinstance(licenses, dict):
            license_ = licenses.get("type")
    return unwrap(license_ or "", 60)


def npm_license_file(directory: Path) -> str | None:
    for file in sorted(directory.iterdir()):
        if file.is_file() and LICENSE_FILE.match(file.name):
            notice = read_license_file(file)
            if notice:
                return notice
    return None


def npm_url(package: dict) -> str:
    repository = package.get("repository")
    url = repository.get("url") if isinstance(repository, dict) else repository
    url = (url or package.get("homepage") or "").strip()
    url = re.sub(r"^git\+", "", url)
    url = re.sub(r"\.git$", "", url)
    url = re.sub(r"^git://", "https://", url)
    url = re.sub(r"^ssh://git@", "https://", url)
    url = re.sub(r"^git@([^:]+):", r"https://\1/", url)
    if re.fullmatch(r"[\w.-]+/[\w.-]+", url):  # the "user/repo" shorthand npm allows
        return "https://github.com/" + url
    return url or f"https://www.npmjs.com/package/{package.get('name', '')}"


def resolve_npm(name: str, from_directory: Path = ELECTRON) -> Path | None:
    """node_modules/<name> as npm installed it: a package's own, then electron/'s."""
    for directory in (from_directory, ELECTRON):
        candidate = directory / "node_modules" / name
        if (candidate / "package.json").is_file():
            return candidate
    return None


def npm_packages() -> list[tuple[str, str, str, str, str | None]]:
    """Production dependencies of electron/: electron-updater and what it needs."""
    root = npm_package_json(ELECTRON)
    direct = root.get("dependencies") or {}
    found: dict[str, tuple[str, str, str, str, str | None]] = {}
    queue = [(name, ELECTRON) for name in direct]
    seen: set[str] = set()
    while queue:
        name, from_directory = queue.pop(0)
        if name in seen:
            continue
        seen.add(name)
        directory = resolve_npm(name, from_directory)
        known = KNOWN_NPM.get(norm(name), ("", ""))
        if directory is None:
            if not known[0]:
                if name in direct:
                    raise SystemExit(f"{name} is a production dependency but not installed: run npm install in electron/")
                continue  # not resolvable here; the installed copy lists it
            found[name] = (name, "-", known[0], known[1], None)
            continue
        package = npm_package_json(directory)
        found[name] = (
            name,
            package.get("version") or "-",
            npm_license(package) or known[0],
            npm_url(package) or known[1],
            npm_license_file(directory),
        )
        queue.extend((dependency, directory) for dependency in package.get("dependencies") or {})
    return sorted(found.values(), key=lambda item: norm(item[0]))


def electron() -> tuple[str, str | None]:
    """Electron's version and the copyright line in its license file."""
    directory = resolve_npm("electron")
    if directory is None:
        return (npm_package_json(ELECTRON).get("devDependencies") or {}).get("electron") or "-", None
    return npm_package_json(directory).get("version") or "-", npm_license_file(directory)


# --- the file -------------------------------------------------------------------------------


def geonames_attribution() -> str:
    """The credit tools/build_places.py records in the place data's metadata (AG70)."""
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))
    from tools.build_places import ATTRIBUTION

    return ATTRIBUTION


def build() -> str:
    stream: list[str] = []
    heading(stream, "Afterglow third-party notices")
    paragraph(
        stream,
        "Afterglow is MIT licensed (see LICENSE). It ships with other people's software: "
        "the desktop app runs Electron and, inside it, Chromium; the backend is a frozen "
        "CPython with the Python packages below; the Map view draws place data from "
        "GeoNames. Everything that ships, and the tools that put it together, is listed "
        "here with its license.",
    )
    paragraph(
        stream,
        "Generated by tools/build_notices.py. Do not edit this file by hand: after changing "
        "requirements.txt, packaging/requirements-build.txt, packaging/requirements-build-mac.txt "
        "or electron/package.json, run '.venv\\Scripts\\python tools\\build_notices.py' and commit "
        "the result. tests/test_notices.py fails when a dependency is missing.",
    )
    paragraph(
        stream,
        "Each entry reads 'name version | license | source'. The indented line below an entry "
        "is the copyright notice from that package's own license file. Licenses are SPDX "
        "identifiers (https://spdx.org/licenses/), or the package's own wording where it has "
        "no identifier.",
    )

    heading(stream, "1. Afterglow")
    paragraph(
        stream,
        "MIT License, copyright (c) 2026 Owen Weber. The full text is LICENSE at the root of "
        "the repository. Nothing else in this file is copyrighted by Afterglow: the notices "
        "below belong to their owners.",
    )

    heading(stream, "2. The desktop app: Electron, Chromium and Node.js")
    paragraph(
        stream,
        "Electron opens the windows (the views, Home and Settings) and hands the network, the "
        "files and the processes to Node.js; Chromium draws the pages. Electron's own notices "
        "are installed with the app: LICENSE for Electron, and LICENSES.chromium.html for "
        "Chromium and for every third-party component inside it, V8, Skia and ffmpeg included.",
    )
    version, notice = electron()
    entry(stream, "Electron", version, "MIT", "https://github.com/electron/electron", notice)
    for name, license_, url in NPM_RUNTIME:
        entry(stream, name, "-", license_, url)

    heading(stream, "3. npm packages the app runs")
    paragraph(
        stream,
        "The production dependencies of electron/package.json (electron-updater, which "
        "downloads and installs updates, and everything it needs), read from each package's "
        "own package.json and license file.",
    )
    for name, version, license_, url, notice in npm_packages():
        entry(stream, name, version, license_, url, notice)

    heading(stream, "4. The bundled backend: CPython and its libraries")
    paragraph(
        stream,
        "The installer's backend is CPython, frozen by PyInstaller (packaging/"
        "afterglow-backend.spec) into one folder, so the installed app needs no Python. The "
        "interpreter brings the libraries below: TLS for the lyrics and artwork lookups, "
        "compression, SQLite and FFI. Which files that is depends on the Python build the "
        "freezer ran on; the licenses cover them either way. Windows' own DLLs are used, "
        "never copied: they come with Windows.",
    )
    python_version = f"{sys.version_info.major}.{sys.version_info.minor}"
    for name, license_, url in RUNTIME:
        entry(stream, name, python_version if name == "CPython" else "-", license_, url)

    heading(stream, "5. Python packages in the backend")
    paragraph(
        stream,
        "The pinned packages the installer builds the backend from (packaging/"
        "requirements-build.txt on Windows, packaging/requirements-build-mac.txt on a Mac) and "
        "what the backend imports at run time (requirements.txt): one list. Windows-only "
        "packages (winrt-*, pycaw, comtypes) and Mac-only ones (PyObjC, uvloop) are both "
        "listed, because each installer ships its own half.",
    )
    packages = python_packages()
    for key in sorted(packages):
        package = packages[key]
        if key in BUILD_ONLY:
            continue
        entry(stream, package["name"], package["version"], package["license"], package["url"], package["notice"])

    heading(stream, "6. Build tooling (PyInstaller and what it needs)")
    paragraph(
        stream,
        "These run on the machine that builds the installer and are not shipped, with one "
        "exception. PyInstaller's bootloader, the small program that unpacks and starts the "
        "frozen backend, is compiled into afterglow-backend.exe (and afterglow-backend on a "
        "Mac). PyInstaller is GPL-2.0-or-later with its Bootloader Exception, which allows "
        "Afterglow to be distributed under the MIT License above; see "
        "https://pyinstaller.org/en/stable/license.html.",
    )
    for key in sorted(packages):
        package = packages[key]
        if key not in BUILD_ONLY:
            continue
        entry(stream, package["name"], package["version"], package["license"], package["url"])

    heading(stream, "7. Map data: GeoNames")
    paragraph(
        stream,
        "The Map view matches place names in the lyrics against a list of cities, states, "
        "countries and landmarks that ships in web/shared/data/places.json, built by "
        "tools/build_places.py.",
    )
    entry(stream, "GeoNames", "-", "CC-BY-4.0", "https://www.geonames.org")
    paragraph(stream, geonames_attribution())

    heading(stream, "8. Where the full license texts are")
    paragraph(
        stream,
        "LICENSE at the root of the repository: the MIT text Afterglow is licensed under. "
        "Most of the MIT packages above ship the same wording with their own copyright "
        "line; theirs is the one that applies to them.",
    )
    paragraph(
        stream,
        "LICENSES.chromium.html in the installed app: the full texts for Chromium and "
        "everything inside it, under BSD-3-Clause, MIT and other licenses.",
    )
    paragraph(
        stream,
        "Every other package's license file is published with the package: the source in its "
        "entry points at the project, whose repository, PyPI page or npm page carries the full "
        "text and the copyright notices.",
    )
    paragraph(stream, "https://spdx.org/licenses/ explains each SPDX identifier used above.")

    while stream and stream[-1] == "":
        stream.pop()
    return "\n".join(stream) + "\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"where to write it (default: {DEFAULT_OUT})")
    args = parser.parse_args(argv)

    text = build()
    if str(args.out) == "-":
        sys.stdout.reconfigure(encoding="utf-8")  # copyright names are not all ASCII
        sys.stdout.write(text)
        return 0
    args.out.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {args.out} ({len(text.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

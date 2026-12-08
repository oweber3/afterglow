"""Build THIRD-PARTY-NOTICES.txt: every license Afterglow ships, text and all.

    .venv\\Scripts\\python tools\\build_notices.py            writes THIRD-PARTY-NOTICES.txt
    .venv\\Scripts\\python tools\\build_notices.py --out -    prints it instead

The file is shipped with the app (packaging/afterglow-backend.spec puts a copy in the
frozen backend, electron/package.json's extraResources puts one in the app's resources),
so it has to carry the licenses themselves, not a list of links: a user who installs
Afterglow has no repository to read.

Reads, and never downloads:

  requirements.txt                      what the backend imports at run time
  packaging/requirements-build.txt      the pinned Windows build (what the installer ships)
  packaging/requirements-build-mac.txt  the pinned Mac build
  electron/package-lock.json            the app's npm packages, with the versions npm installs
  electron/package.json                 electron/package.json's production dependencies
  LICENSE                               Afterglow's own MIT text
  tools/build_places.py                 GeoNames' attribution for the Map view's place data
  licenses/                             texts for components no machine can install here
                                        (the other platform's packages, CPython's C libraries)

Versions come from those files, never from what happens to be installed: the app ships
the pinned versions, so the notices must name them. The license texts come from the
installed copy of each pinned package (importlib.metadata's license files) and from
electron/node_modules, and the generator stops rather than mix a text from one version
with the name of another: install the pinned set first (see "Regenerating" below). Texts
for components that cannot be installed on the machine running the generator are read
from licenses/ instead (only one platform's packages install anywhere), and those win
when present, so a Windows run and a Mac run write the same file.

The output is deterministic: no dates, no machine paths, entries sorted by name. A test
(tests/test_notices.py) compares it against the pins and checks that every entry carries
its license text, so a package cannot ship without one.

Regenerating, after changing a version or a package:

  py -3.12 -m venv ..\\build-venv
  ..\\build-venv\\Scripts\\python -m pip install -r packaging\\requirements-build.txt
  cd electron && npm ci && cd ..
  ..\\build-venv\\Scripts\\python tools\\build_notices.py

then commit THIRD-PARTY-NOTICES.txt (and licenses/ if a text changed).
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import re
import sys
import textwrap
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / "THIRD-PARTY-NOTICES.txt"
ELECTRON = REPO / "electron"
# License texts of the components that are not installed Python distributions or npm
# packages on this machine: see licenses/README.md for where each one comes from.
LICENSES = REPO / "licenses"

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
# links or compiles in. (name, version, license, source, folder in licenses/, note).
# Versions are those of the CPython 3.12.10 Windows build that packaging/build.ps1
# freezes; update them when the build's CPython changes (the texts in licenses/ too).
RUNTIME = (
    ("CPython", "3.12.10", "PSF-2.0", "https://github.com/python/cpython", "CPython", None),
    (
        "OpenSSL",
        "3.0.16",
        "Apache-2.0",
        "https://www.openssl.org",
        "OpenSSL",
        "Frozen as libcrypto-3.dll and libssl-3.dll: TLS for the lyrics and artwork lookups.",
    ),
    (
        "zlib",
        "1.3.1",
        "Zlib",
        "https://zlib.net",
        "zlib",
        "Compiled into the backend's zlib extension module.",
    ),
    (
        "bzip2",
        "1.0.8",
        "bzip2-1.0.6",
        "https://sourceware.org/bzip2/",
        "bzip2",
        "Compiled into the backend's bz2 extension module.",
    ),
    (
        "XZ Utils",
        "-",
        "0BSD",
        "https://tukaani.org/xz/",
        "xz-utils",
        "Compiled into the backend's lzma extension module.",
    ),
    (
        "SQLite",
        "3.49.1",
        "public domain",
        "https://sqlite.org",
        "sqlite",
        "Frozen as sqlite3.dll.",
    ),
    (
        "Expat",
        "2.7.1",
        "MIT",
        "https://libexpat.github.io",
        "expat",
        "Compiled into the backend's pyexpat extension module.",
    ),
    ("libffi", "-", "MIT", "https://github.com/libffi/libffi", "libffi", "Frozen as libffi-8.dll."),
    (
        "mpdecimal",
        "2.5.1",
        "BSD-2-Clause",
        "https://www.bytereef.org/mpdecimal/",
        "mpdecimal",
        "Compiled into the backend's decimal extension module.",
    ),
    (
        "Microsoft VC++ runtime",
        "-",
        "Microsoft redistributable",
        "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist",
        "MSVC-runtime",
        "Frozen as vcruntime140.dll and vcruntime140_1.dll.",
    ),
)

# Packages one platform installs and the other cannot, so the texts both installers need
# cannot be read on one machine: (license, source URL, folder in licenses/). The vendored
# text wins, and is checked against the installed copy whenever the package is installed,
# so the file comes out the same on Windows and on a Mac without going stale.
VENDORED_PY = {
    "colorama": ("BSD-3-Clause", "https://github.com/tartley/colorama", "colorama"),
    "comtypes": ("MIT", "https://github.com/enthought/comtypes", "comtypes"),
    "macholib": ("MIT", "https://github.com/ronaldoussoren/macholib", "macholib"),
    "pefile": ("MIT", "https://github.com/erocarrera/pefile", "pefile"),
    "psutil": ("BSD-3-Clause", "https://github.com/giampaolo/psutil", "psutil"),
    "pycaw": ("MIT", "https://github.com/AndreMiras/pycaw", "pycaw"),
    "pywin32-ctypes": ("BSD-3-Clause", "https://github.com/enthought/pywin32-ctypes", "pywin32-ctypes"),
    "pyobjc-core": ("MIT", "https://github.com/ronaldoussoren/pyobjc", "pyobjc"),
    "pyobjc-framework-cocoa": ("MIT", "https://github.com/ronaldoussoren/pyobjc", "pyobjc"),
    "pyobjc-framework-quartz": ("MIT", "https://github.com/ronaldoussoren/pyobjc", "pyobjc"),
    "uvloop": ("MIT OR Apache-2.0", "https://github.com/MagicStack/uvloop", "uvloop"),
    "winrt-runtime": ("MIT", "https://github.com/pywinrt/pywinrt", "winrt"),
    "winrt-windows-foundation": ("MIT", "https://github.com/pywinrt/pywinrt", "winrt"),
    "winrt-windows-foundation-collections": ("MIT", "https://github.com/pywinrt/pywinrt", "winrt"),
    "winrt-windows-media-control": ("MIT", "https://github.com/pywinrt/pywinrt", "winrt"),
    "winrt-windows-storage-streams": ("MIT", "https://github.com/pywinrt/pywinrt", "winrt"),
}

# The web fonts the Settings window ships (electron/settings/renderer/fonts): each one's
# license file sits next to it in that folder and ships with the app. (name, license, URL)
FONTS = (
    ("Inter", "OFL-1.1", "https://github.com/rsms/inter"),
    ("Nunito", "OFL-1.1", "https://github.com/googlefonts/nunito"),
    ("Newsreader", "OFL-1.1", "https://github.com/productiontype/Newsreader"),
    ("Roboto Condensed", "OFL-1.1", "https://github.com/googlefonts/roboto-2"),
    ("TeX Gyre Heros", "LPPL-1.3c", "https://www.gust.org.pl/projects/e-foundry/tex-gyre"),
)
FONT_LICENSE_FILES = {"OFL-1.1": "OFL.txt", "LPPL-1.3c": "GUST-FONT-LICENSE.txt"}
FONTS_DIR = ELECTRON / "settings" / "renderer" / "fonts"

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
WIDTH = 78


@dataclass
class Entry:
    """One line of the notices, and the license files it is filed with."""

    name: str
    version: str
    license: str
    url: str
    files: list[tuple[str, str]] = field(default_factory=list)  # (file name, full text)
    note: str | None = None


def norm(name: str) -> str:
    """The same name however it is spelled: winrt-Windows.Media.Control, fastapi, PyYAML."""
    return re.sub(r"[-_.]+", "-", name.strip()).strip("-").lower()


VENDORED_PY = {norm(name): value for name, value in VENDORED_PY.items()}


# --- reading the pins -----------------------------------------------------------------------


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


def python_pins() -> dict[str, dict]:
    """Every package the backend runs on or is built with, with the version to print.

    The version comes from the pins in packaging/requirements-build*.txt, never from what
    is installed: the installers freeze those versions, so those are what ships. A package
    that only appears in requirements.txt has no pin to ship, so it is an error: pin it.
    """
    packages: dict[str, dict] = {}
    for relative in REQUIREMENT_FILES:
        for name, version in read_requirements(REPO / relative):
            key = norm(name)
            package = packages.setdefault(key, {"name": name, "version": "", "pinned_in": []})
            package["pinned_in"].append(relative)
            if not version:
                continue
            if package["version"] and package["version"] != version:
                raise SystemExit(
                    f"{name}: {package['version']} is pinned in one file and {version} in {relative}. "
                    "Both installers must ship the same version, or the notices cannot name one."
                )
            package["version"] = version
    for key, package in packages.items():
        if not package["version"]:
            raise SystemExit(
                f"{package['name']} has no pinned version ({', '.join(package['pinned_in'])}). "
                "Add it to packaging/requirements-build.txt and packaging/requirements-build-mac.txt, "
                "so the notices name the version that ships."
            )
    return packages


def this_platforms_pins(pinned_in: list[str] | tuple[str, ...]) -> str:
    """The pinned file this machine installs: the Mac one on a Mac, the Windows one here."""
    wanted = "packaging/requirements-build-mac.txt" if sys.platform == "darwin" else "packaging/requirements-build.txt"
    return wanted if wanted in pinned_in else pinned_in[0]


def check_pinned_version(name: str, pinned: str, installed: str | None, pinned_in: list[str] | tuple[str, ...]) -> None:
    """Refuse to describe an installed copy that is not the pinned release.

    The license files in the installed copy belong to the installed version. Pairing them
    with the pinned version's name would misreport what ships, so stop and say what to do.
    """
    files = this_platforms_pins(pinned_in)
    if installed is None:
        raise SystemExit(
            f"{name} {pinned} is not installed, so its license files cannot be read. "
            f"Install the pinned build first: python -m pip install -r {files} "
            "(see this file's docstring for the whole sequence)."
        )
    if installed != pinned:
        raise SystemExit(
            f"{name}: the pin says {pinned} ({files}) but {installed} is installed, so the "
            f"license files here belong to {installed}, not to what ships. "
            f"Run: python -m pip install -r {files}"
        )


# --- Python: what the packaged backend ships -------------------------------------------------

def distribution(name: str) -> importlib.metadata.Distribution | None:
    try:
        return importlib.metadata.distribution(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def read_text(path: Path) -> str:
    """A license file as text: UTF-8, no CRLF, no blank lines bolted on the ends."""
    text = path.read_text(encoding="utf-8", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def license_of(dist: importlib.metadata.Distribution) -> str:
    metadata = dist.metadata
    expression = (metadata.get("License-Expression") or "").strip()
    if expression:
        return expression
    for classifier in metadata.get_all("Classifier") or []:
        if classifier in CLASSIFIERS:
            return CLASSIFIERS[classifier]
    text = (metadata.get("License") or "").strip()
    if text:
        first = text.splitlines()[0].strip()
        return LICENSE_FIELDS.get(first.lower(), unwrap(first, 60))
    return ""


def url_of(dist: importlib.metadata.Distribution) -> str:
    metadata = dist.metadata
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


def unwrap(text: str, limit: int = 160) -> str:
    return re.sub(r"\s+", " ", text).strip()[:limit].strip()


def label_of(file: str) -> str:
    """A license file's name without the machine-specific dist-info folder."""
    label = re.sub(r"^[^/]*\.dist-info/", "", str(file).replace("\\", "/"))
    return label


def distribution_texts(dist: importlib.metadata.Distribution) -> list[tuple[str, str]]:
    """Every license file in the distribution, in full, once each."""
    found: dict[str, str] = {}
    seen: set[str] = set()
    for file in sorted(dist.files or [], key=str):
        if not LICENSE_FILE.match(Path(str(file)).name):
            continue
        try:
            text = read_text(Path(dist.locate_file(file)))
        except OSError:
            continue
        if not text:
            continue
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if digest in seen:  # a wheel often carries the same text twice
            continue
        seen.add(digest)
        found[label_of(str(file))] = text
    return sorted(found.items())


def vendored_texts(folder: str) -> list[tuple[str, str]]:
    """The texts in licenses/<folder>: reference copies of what is not installed here."""
    directory = LICENSES / folder
    if not directory.is_dir():
        raise SystemExit(
            f"licenses/{folder} is missing: it holds the license text of a component that "
            "cannot be read from an installed package. See licenses/README.md."
        )
    return [(path.name, read_text(path)) for path in sorted(directory.iterdir()) if path.is_file()]


def check_vendored_texts(package: dict, folder: str, files: list[tuple[str, str]]) -> None:
    """Where this package is installed, the vendored text has to be its text.

    licenses/ carries the other platform's packages. On the platform that does have them
    installed, compare, so a version bump that brings a new license text is caught here
    instead of leaving the old one in the file.
    """
    dist = distribution(package["name"])
    if dist is None:
        return  # the other platform's half: the vendored text is all there is
    check_pinned_version(package["name"], package["version"], dist.version, package["pinned_in"])
    installed = {text for _, text in distribution_texts(dist)}
    if not installed:
        return  # the package publishes no license file of its own (pyobjc-core, for one)
    for label, text in files:
        if text not in installed:
            raise SystemExit(
                f"{package['name']} {dist.version}: licenses/{folder}/{label} is not the text "
                "that copy carries. Copy its license file over the vendored one and commit."
            )


def python_entry(key: str, package: dict) -> Entry:
    vendored = VENDORED_PY.get(key)
    if vendored:
        license_, url, folder = vendored
        files = vendored_texts(folder)
        check_vendored_texts(package, folder, files)
        return Entry(package["name"], package["version"], license_, url, files)
    dist = distribution(package["name"])
    check_pinned_version(
        package["name"], package["version"], dist.version if dist else None, package["pinned_in"]
    )
    assert dist is not None  # check_pinned_version raised otherwise
    files = distribution_texts(dist)
    if not files:
        raise SystemExit(
            f"{package['name']} {dist.version} ships no license file. Put its text in "
            "licenses/ and add it to VENDORED_PY, so the notices can carry it."
        )
    return Entry(package["name"], package["version"], license_of(dist), url_of(dist), files)


def python_entries() -> tuple[list[Entry], list[Entry]]:
    """(what ships, build tooling) for every pinned Python package, in name order."""
    shipped, tooling = [], []
    for key, package in sorted(python_pins().items()):
        entry = python_entry(key, package)
        (tooling if key in BUILD_ONLY else shipped).append(entry)
    return shipped, tooling


# --- npm: the app's own packages ------------------------------------------------------------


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


def npm_lock() -> dict:
    return json.loads((ELECTRON / "package-lock.json").read_text(encoding="utf-8"))


def npm_pinned() -> list[dict]:
    """electron/package-lock.json's production packages: name, version, folder.

    The lock is committed, so this works without node_modules, and the versions are the
    ones `npm ci` installs rather than whatever is lying around.
    """
    packages = npm_lock().get("packages") or {}
    found: dict[tuple[str, str], dict] = {}
    for path, info in sorted(packages.items()):
        if not path or info.get("dev") or info.get("devOptional") or info.get("optional"):
            continue
        if info.get("peer") or info.get("link"):
            continue
        name = path.rsplit("node_modules/", 1)[-1]
        version = info.get("version") or "-"
        key = (norm(name), version)
        current = found.get(key)
        if current is None or len(path) < len(current["path"]):
            found[key] = {"name": name, "version": version, "path": path}
    return sorted(found.values(), key=lambda item: (norm(item["name"]), item["version"]))


def npm_license_texts(directory: Path) -> list[tuple[str, str]]:
    return [
        (path.name, read_text(path))
        for path in sorted(directory.iterdir())
        if path.is_file() and LICENSE_FILE.match(path.name)
    ]


def npm_entries() -> list[Entry]:
    entries = []
    for package in npm_pinned():
        directory = ELECTRON / package["path"]
        manifest = directory / "package.json"
        if not manifest.is_file():
            raise SystemExit(
                f"{package['name']} {package['version']} is in electron/package-lock.json but "
                f"{package['path']} is not there: its license file cannot be read. "
                "Run npm ci in electron/ (see this file's docstring)."
            )
        data = json.loads(manifest.read_text(encoding="utf-8"))
        installed = data.get("version") or "-"
        if installed != package["version"]:
            raise SystemExit(
                f"{package['name']}: electron/package-lock.json pins {package['version']} but "
                f"{installed} is installed, so the license file here belongs to {installed}. "
                "Run npm ci in electron/."
            )
        files = npm_license_texts(directory)
        note = None
        if not files:
            note = (
                "This package publishes no license file; its package.json declares "
                f"{npm_license(data) or 'no license'}."
            )
        entries.append(
            Entry(package["name"], package["version"], npm_license(data), npm_url(data), files, note)
        )
    return entries


def electron_entries() -> list[Entry]:
    """Electron, and the two runtimes inside it (whose notices ship in its own files)."""
    locked = (npm_lock().get("packages") or {}).get("node_modules/electron") or {}
    pin = locked.get("version") or "-"
    directory = ELECTRON / "node_modules" / "electron"
    manifest = directory / "package.json"
    if not manifest.is_file():
        raise SystemExit(
            "electron is in electron/package-lock.json but electron/node_modules/electron is "
            "not there: its license file cannot be read. Run npm ci in electron/."
        )
    installed = json.loads(manifest.read_text(encoding="utf-8")).get("version") or "-"
    if installed != pin:
        raise SystemExit(
            f"electron: electron/package-lock.json pins {pin} but {installed} is installed, so "
            f"the license file here belongs to {installed}. Run npm ci in electron/."
        )
    shipped = next(
        (path for path in (directory / "dist" / "LICENSE", directory / "LICENSE") if path.is_file()),
        None,
    )
    if shipped is None:
        raise SystemExit("electron: neither node_modules/electron/dist/LICENSE nor LICENSE exists.")
    electron = Entry(
        "Electron",
        installed,
        "MIT",
        "https://github.com/electron/electron",
        # electron-builder moves Electron's LICENSE to this name in the installed app.
        [("LICENSE.electron.txt", read_text(shipped))],
    )
    chromium = Entry(
        "Chromium",
        "-",
        "BSD-3-Clause",
        "https://www.chromium.org",
        note=(
            "Electron is Chromium and Node.js in one program: the pages, the GPU process, V8, "
            "Skia and ffmpeg are Chromium's. The full notices for Chromium and every component "
            "inside it ship in LICENSES.chromium.html, which electron-builder keeps in the "
            "installed app beside LICENSE.electron.txt; it is several megabytes, so this file "
            "does not repeat it."
        ),
    )
    node = Entry(
        "Node.js",
        "-",
        "MIT",
        "https://nodejs.org",
        note="Node.js' own notices are in that same LICENSES.chromium.html.",
    )
    return [electron, chromium, node]


def font_entries() -> list[Entry]:
    """The shipped web fonts, each with the license file that ships beside it."""
    entries = []
    for name, license_, url in FONTS:
        path = FONTS_DIR / FONT_LICENSE_FILES[license_]
        if not path.is_file():
            raise SystemExit(f"{name}: {path} is missing, so its license cannot be read")
        entries.append(
            Entry(
                name,
                "-",
                license_,
                url,
                [(path.name, read_text(path))],
                "A Latin subset, shipped as a woff2 file in electron/settings/renderer/fonts "
                "and used by the Settings window's typefaces.",
            )
        )
    return entries


# --- the file -------------------------------------------------------------------------------


def paragraph(stream: list[str], text: str) -> None:
    if stream and stream[-1] != "":
        stream.append("")
    stream.extend(textwrap.wrap(text, WIDTH, break_long_words=False, break_on_hyphens=False))
    stream.append("")


def bullet(stream: list[str], text: str) -> None:
    if stream and stream[-1] != "":
        stream.append("")
    wrapped = textwrap.wrap(text, WIDTH - 4, break_long_words=False, break_on_hyphens=False)
    stream.append("  - " + wrapped[0])
    stream.extend("    " + line for line in wrapped[1:])
    stream.append("")


def heading(stream: list[str], title: str) -> None:
    if stream and stream[-1] != "":
        stream.append("")
    stream.append(title)
    stream.append("=" * len(title) if not title[0].isdigit() else "-" * len(title))
    stream.append("")


def license_block(stream: list[str], label: str, text: str) -> None:
    """One license file, in full, fenced so its start and end are obvious."""
    stream.append(f"  ~~~ {label} ~~~")
    stream.extend(text.splitlines())
    stream.append("  ~~~")
    stream.append("")


def entry(stream: list[str], item: Entry) -> None:
    if not item.license or not item.url:
        raise SystemExit(
            f"{item.name}: no license or no source URL; add it to VENDORED_PY, or fix the "
            "package's metadata"
        )
    if not item.files and not item.note:
        raise SystemExit(f"{item.name}: no license text and no note saying where it ships")
    stream.append(f"  {item.name} {item.version or '-'} | {item.license} | {item.url}")
    if item.note:
        wrapped = textwrap.wrap(item.note, WIDTH - 4, break_long_words=False, break_on_hyphens=False)
        stream.extend("    " + line for line in wrapped)
    stream.append("")
    for label, text in item.files:
        license_block(stream, label, text)


def afterglow_text() -> str:
    return read_text(REPO / "LICENSE")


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
        "Afterglow is MIT licensed. It ships with other people's software: the desktop app "
        "runs Electron, and Chromium inside it, and draws the Settings window in five web "
        "fonts; the backend is a frozen CPython with the Python packages below; the Map view "
        "draws place data from GeoNames. Everything that ships, and the tools that put it "
        "together, is listed here with its license.",
    )
    paragraph(
        stream,
        "Each entry reads 'name version | license | source', then the package's own license "
        "files, reproduced in full between lines of tildes that name each file. Nothing here "
        "is a pointer to a website: the text ships with Afterglow. The one exception is "
        "Electron, which brings its own notices as files and ships them with the app "
        "(LICENSE.electron.txt and LICENSES.chromium.html, section 2). Licenses are SPDX "
        "identifiers (https://spdx.org/licenses/), or the package's own wording where it has "
        "no identifier.",
    )
    paragraph(
        stream,
        "Generated by tools/build_notices.py. Do not edit this file by hand: change a "
        "dependency or a version, run the generator, and commit the result. "
        "tests/test_notices.py fails when a pinned package is missing, when a version is not "
        "the pinned one, or when an entry has no license text.",
    )

    heading(stream, "1. Afterglow")
    paragraph(
        stream,
        "Afterglow itself, MIT License, copyright (c) 2026 Owen Weber: this is LICENSE at the "
        "root of the repository, reproduced in full. Nothing else in this file is "
        "Afterglow's: every text below belongs to the package it is filed under, with that "
        "package's own copyright lines.",
    )
    license_block(stream, "LICENSE", afterglow_text())

    heading(stream, "2. The desktop app: Electron, Chromium and Node.js")
    paragraph(
        stream,
        "Electron opens Afterglow's windows (the views, Home, Settings) and hands the network, "
        "the files and the processes to Node.js; Chromium draws the pages. Electron licenses "
        "itself under the MIT License, reproduced below.",
    )
    paragraph(
        stream,
        "Electron's notices come with Electron, and electron-builder keeps them in the "
        "installed app: Electron's own LICENSE is installed as LICENSE.electron.txt, and "
        "LICENSES.chromium.html sits beside it. That HTML file is the full notices for "
        "Chromium and every component inside it, V8, Skia and ffmpeg included, and for "
        "Node.js. Both files ship with the app, so this file names them rather than "
        "repeating several megabytes.",
    )
    for item in electron_entries():
        entry(stream, item)

    heading(stream, "3. npm packages the app runs")
    paragraph(
        stream,
        "The production dependencies of electron/package.json and everything they install: "
        "electron-updater downloads and installs Afterglow's updates, and these are the "
        "packages it runs with. Names and versions are read from electron/package-lock.json, "
        "so this is what npm ci puts in electron/, not whatever happened to be on the machine "
        "that generated this file; the license texts are read from those installed packages.",
    )
    paragraph(
        stream,
        "electron/package.json's build file list leaves Markdown out of the app, and three "
        "licenses are Markdown (graceful-fs's and sax's LICENSE.md, ms's license.md). The "
        "list now keeps **/LICENSE* after that exclusion, so those files ship inside the app "
        "too, and their texts are below in full either way.",
    )
    for item in npm_entries():
        entry(stream, item)

    heading(stream, "4. Fonts in the Settings window")
    paragraph(
        stream,
        "The Settings window's typefaces are five web fonts, shipped as woff2 files in "
        "electron/settings/renderer/fonts, each next to the license file reproduced below. "
        "Four are under the SIL Open Font License 1.1. TeX Gyre Heros is under the GUST Font "
        "License, which is the LaTeX Project Public License 1.3c with GUST's request about "
        "renaming derived fonts.",
    )
    for item in font_entries():
        entry(stream, item)

    heading(stream, "5. The bundled backend: CPython and the libraries it links")
    paragraph(
        stream,
        "The installer's backend is CPython, frozen by PyInstaller "
        "(packaging/afterglow-backend.spec) into one folder, so the installed app needs no "
        "Python. The interpreter's folder carries the libraries below: TLS for the lyrics and "
        "artwork lookups, compression, SQLite and FFI. Some are separate DLLs on Windows "
        "(libcrypto-3.dll, libssl-3.dll, sqlite3.dll, libffi-8.dll) and are frozen with the "
        "backend; zlib, bzip2, XZ Utils, Expat and mpdecimal are compiled into the extension "
        "modules that use them. Which files a build has depends on the Python build "
        "it was made from; these licenses cover them either way. Windows' own system DLLs "
        "(the Universal C Runtime, the Windows API) are used, never copied: they come with "
        "Windows. The C++ runtime DLLs that come with the Python build are frozen with the "
        "backend and are the last entry in this section.",
    )
    paragraph(
        stream,
        "Versions are those of the CPython 3.12 build the installers freeze. A dash means the "
        "component does not report its patch version to Python; its license text is the same "
        "across patch releases.",
    )
    for name, version, license_, url, folder, note in RUNTIME:
        entry(stream, Entry(name, version, license_, url, vendored_texts(folder), note))

    heading(stream, "6. Python packages in the backend")
    shipped, tooling = python_entries()
    paragraph(
        stream,
        "The pinned packages the installer builds the backend from (packaging/"
        "requirements-build.txt on Windows, packaging/requirements-build-mac.txt on a Mac) and "
        "what the backend imports at run time (requirements.txt): one list, with the pinned "
        "versions. Windows-only packages (winrt-*, pycaw, comtypes) and Mac-only ones (PyObjC, "
        "uvloop) are both listed, because each installer ships its own half.",
    )
    paragraph(
        stream,
        "Some wheels bundle more than their own code, and their license files say what: "
        "NumPy's carries OpenBLAS, LAPACK and the GCC runtime library with its exception; "
        "Pillow's carries libjpeg-turbo, libwebp, Freetype, OpenJPEG, libtiff and lcms2. Those "
        "files are reproduced in full below, so the components the wheels bundle are covered.",
    )
    for item in shipped:
        entry(stream, item)

    heading(stream, "7. Build tooling: PyInstaller and what it needs")
    paragraph(
        stream,
        "These run on the machine that builds the installer and are not shipped, except for "
        "two pieces of PyInstaller. Its bootloader, the small program that unpacks and starts "
        "the frozen backend, is compiled into afterglow-backend.exe (and into "
        "afterglow-backend on a Mac); it is used unmodified. PyInstaller is GPL-2.0-or-later "
        "with its Bootloader Exception, which is what allows Afterglow to ship it under the "
        "MIT License above; see https://pyinstaller.org/en/stable/license.html. Its license, "
        "exception included, is below.",
    )
    paragraph(
        stream,
        "The other piece is PyInstaller's runtime hooks, which it writes into the frozen "
        "backend as pyi_rth_*.py files. Those are licensed under the Apache License, Version "
        "2.0, and that text is below with PyInstaller's.",
    )
    for item in tooling:
        entry(stream, item)

    heading(stream, "8. Map data: GeoNames")
    paragraph(
        stream,
        "The Map view matches place names in the lyrics against a list of cities, states, "
        "countries and landmarks that ships in web/shared/data/places.json, built by "
        "tools/build_places.py.",
    )
    entry(stream, Entry("GeoNames", "-", "CC-BY-4.0", "https://www.geonames.org", vendored_texts("GeoNames")))
    paragraph(stream, geonames_attribution())
    paragraph(
        stream,
        "Afterglow does not ship the GeoNames files. tools/build_places.py downloads "
        "cities15000.zip and countryInfo.txt from the GeoNames dump "
        "(https://download.geonames.org/export/dump/, whose readme describes the extract: "
        "https://download.geonames.org/export/dump/readme.txt) and ships only this derived "
        "list. The changes it makes to that data:",
    )
    bullet(
        stream,
        "records filtered: US and Canadian cities of 15,000 and up, cities of 50,000 and up in "
        "GB, AU, NZ and IE, 500,000 and up elsewhere, capitals of 100,000 and up, plus a fixed "
        "list of well-known smaller cities; the list is trimmed by population until it fits a "
        "size budget. Countries are read from countryInfo.txt, Georgia is dropped in favor of "
        "the US state, Myanmar [Burma] is renamed Myanmar, and England, Scotland and Wales are "
        "added as their own entries.",
    )
    bullet(
        stream,
        "names: each city's display string is built from its GeoNames name and administrative "
        "code (\"Chicago, IL\"); a few are overridden (\"Washington, D.C.\", \"New York, NY\"), "
        "and \"New York City\" is renamed \"New York City\" where GeoNames' asciiname differs.",
    )
    bullet(
        stream,
        "aliases added: nicknames and short forms for countries, states and large cities "
        "(\"USA\", \"UK\", \"Holland\", \"Cali\", \"LA\", \"Sevilla\"), \"Saint\"/\"St.\" "
        "pairs, an exact-capitalization subset for abbreviations and mixed-case phrases, and "
        "an ambiguity flag for single common words, which then match only capitalized.",
    )
    bullet(
        stream,
        "not carried over: coordinates, population figures and GeoNames IDs. The landmarks, "
        "streets, bridges, arenas, neighborhoods and regions are hand-written, not GeoNames'.",
    )
    paragraph(
        stream,
        "GeoNames asks that its data be credited and linked to https://www.geonames.org; its "
        "disclaimer is at https://www.geonames.org/disclaimer.html. The list is used under "
        "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/.",
    )

    heading(stream, "9. What ships, and how this file is made")
    paragraph(
        stream,
        "The installed app carries this file twice: next to the frozen backend "
        "(backend/_internal/THIRD-PARTY-NOTICES.txt on Windows and on a Mac) and in the app's "
        "resources (resources\\THIRD-PARTY-NOTICES.txt on Windows, "
        "Contents/Resources/THIRD-PARTY-NOTICES.txt on a Mac). Electron's LICENSE.electron.txt "
        "and LICENSES.chromium.html ship with it, as section 2 describes.",
    )
    paragraph(
        stream,
        "The generator reads the versions from packaging/requirements-build.txt, packaging/"
        "requirements-build-mac.txt, requirements.txt and electron/package-lock.json, and the "
        "texts from the installed copies of exactly those versions (importlib.metadata's "
        "license files and electron/node_modules), so a text can never describe a version "
        "other than the one named. Texts for components no machine here can install (the other "
        "platform's packages, CPython's C libraries) come from licenses/ in the repository, "
        "which licenses/README.md documents, and the fonts' texts from the license files that "
        "ship beside the fonts themselves.",
    )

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
    print(f"wrote {args.out} ({len(text.splitlines())} lines, {len(text) // 1024} kB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

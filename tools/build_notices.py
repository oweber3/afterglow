"""Build THIRD-PARTY-NOTICES.txt: every license Afterglow ships, text and all.

    .venv\\Scripts\\python tools\\build_notices.py                writes THIRD-PARTY-NOTICES.txt
    .venv\\Scripts\\python tools\\build_notices.py --out -        prints it instead
    .venv\\Scripts\\python tools\\build_notices.py --offline      only from the wheel cache
    .venv\\Scripts\\python tools\\build_notices.py --refresh-externals
                                                                rewrites licenses/CPython/externals.json

The file is shipped with the app (packaging/afterglow-backend.spec puts a copy in the
frozen backend, electron/package.json's extraResources puts one in the app's resources),
so it has to carry the licenses themselves, not a list of links: a user who installs
Afterglow has no repository to read.

Afterglow ships a Windows build and two Mac builds, and they do not carry the same
third-party code: the Windows installer freezes a CPython built from PCbuild's external
libraries, the Mac builds freeze the python.org CPython; and the wheels of NumPy and
Pillow differ per platform, because
their macOS builds link different libraries (Pillow's macOS wheels link libxcb, libXau and
libXdmcp; its Windows wheels do not). So the license texts are collected per platform:

  * every pinned Python package has its wheel downloaded for each platform that installs
    it (pip download --only-binary=:all: --platform ... --no-deps), and the license files
    come out of that wheel: the ones its metadata declares (License-File), everything under
    *.dist-info/licenses/, and any LICENSE / COPYING / NOTICE file the package carries;
  * where the platforms' wheels carry the same files the entry prints them once, and where
    they differ it prints each platform's own files under a [Windows] / [macOS] label;
  * the C libraries CPython links have no machine-readable license file anywhere, so their
    versions are recorded in licenses/CPython/externals.json (from PCbuild/get_externals.bat
    and Mac/BuildScript/build-installer.py at the pinned CPython tag) and their texts sit in
    licenses/, one folder each, with their provenance in licenses/README.md;
  * a few wheels compile a library whose own license file no artifact carries (PyYAML's
    LibYAML, watchfiles' PyO3), and one npm package publishes none at all (lazy-val): their
    texts are in licenses/ as well, and BUNDLED and NPM_FALLBACKS below say which package
    each one ships in. An npm production package that ends up with neither a license file
    of its own nor a fallback stops the generator;
  * the Windows installer's NSIS plug-in is read from electron-builder's own resources
    (electron/node_modules/app-builder-lib/templates/nsis/include/StdUtils.nsh), because
    that file's header is the plug-in's notice as electron-builder ships it; the notice of
    the Apache-origin Base64 code the plug-in embeds is in licenses/StdUtils/, which no
    binary of the plug-in carries;
  * the apps' npm packages are read from electron/package-lock.json and electron/node_modules,
    and the web views' own license files from web/.

Reads, and downloads only the pinned wheels into a cache:

  requirements.txt                      what the backend imports at run time
  packaging/requirements-build.txt      the pinned Windows build (what the installer ships)
  packaging/requirements-build-mac.txt  the pinned Mac build
  electron/package-lock.json            the app's npm packages, with the versions npm installs
  electron/node_modules                 their license files
  LICENSE                               Afterglow's own MIT text
  licenses/                             texts no wheel carries (CPython's C libraries, LPPL)
  web/                                  the web views' license files
  licenses/CPython/externals.json       the C library versions the pinned CPython links

and writes, beside itself:

  licenses/declared-files.json          the license files each pinned wheel's metadata
                                        declares (License-File), per package and version,
                                        with the SHA-256 of each text the platforms carry
                                        for it. The tests check that the committed notices
                                        carry every name in it, and that their bodies have
                                        those hashes, which they can do without the wheel
                                        cache: CI has no wheels, and a text dropped from the
                                        notices still fails there.

Versions come from the pins, never from what happens to be installed: the app ships the
pinned versions, so the notices must name them. The wheel cache (default:
~/.cache/afterglow-notices-wheels, or $AFTERGLOW_NOTICES_WHEELS) makes a second run
offline-fast, and --offline turns a missing wheel into an error instead of a download,
which is how the tests use it.

The output is deterministic: no dates, no machine paths, entries sorted by name. A test
(tests/test_notices.py) compares it against the pins and checks that every entry carries
its license text, so a package cannot ship without one.

Regenerating, after changing a version or a package:

  cd electron && npm ci && cd ..        (once, for the npm texts)
  .venv\\Scripts\\python tools\\build_notices.py
  git diff THIRD-PARTY-NOTICES.txt licenses/   and commit

Bumping CPython: change CPYTHON below, run --refresh-externals, and update the
licenses/ texts whose version changed (licenses/README.md says which is which).
"""
from __future__ import annotations

import argparse
import email.parser
import hashlib
import json
import os
import re
import subprocess
import sys
import textwrap
import urllib.request
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / "THIRD-PARTY-NOTICES.txt"
ELECTRON = REPO / "electron"
WEB_FOLDER = REPO / "web"
# License texts of the components no installed package or wheel can provide: see
# licenses/README.md for where each one comes from.
LICENSES = REPO / "licenses"
# The license files the pinned wheels declare, written beside the notices: the tests read
# it instead of a wheel, so they can check the committed file on a machine with no cache,
# text and all.
MANIFEST = LICENSES / "declared-files.json"
# The CPython both builds freeze. The Mac builders (python.org's installer) and the
# Windows one (PCbuild) are pinned to the same release, and .github/workflows/release.yml
# pins the Python its runners install to this exact version, so the notices and the
# binaries cannot drift apart.
CPYTHON = "3.12.10"
CPYTHON_SOURCE = "https://raw.githubusercontent.com/python/cpython/v{version}/{path}"
EXTERNALS = LICENSES / "CPython" / "externals.json"

REQUIREMENTS = "requirements.txt"
WINDOWS_PINS = "packaging/requirements-build.txt"
MAC_PINS = "packaging/requirements-build-mac.txt"

# PyInstaller and its own dependencies: they run on the machine that builds the app.
# Only PyInstaller's bootloader is compiled into what ships (section 9).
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

# The C libraries the bundled CPython links or compiles in: (name, license, source URL,
# folder in licenses/, what it is, one note per platform). The versions come from
# licenses/CPython/externals.json, which records them per platform, so this table only says
# what each one is and where it ends up in the frozen backend.
RUNTIME = {
    "openssl": (
        "OpenSSL",
        "Apache-2.0",
        "https://www.openssl.org",
        "OpenSSL",
        {
            "windows": "Frozen as libcrypto-3.dll and libssl-3.dll: the TLS for the lyrics "
            "and artwork lookups.",
            "macos": "Built by the python.org installer and linked into the framework, so "
            "PyInstaller freezes libcrypto.3.dylib and libssl.3.dylib with the backend: the "
            "TLS for the lyrics and artwork lookups.",
        },
    ),
    "zlib": (
        "zlib",
        "Zlib",
        "https://zlib.net",
        "zlib",
        {
            "windows": "Compiled into the backend's zlib extension module.",
            "macos": "macOS's own libz, linked by the framework and never copied.",
        },
    ),
    "bzip2": (
        "bzip2",
        "bzip2-1.0.6",
        "https://sourceware.org/bzip2/",
        "bzip2",
        {
            "windows": "Compiled into the backend's bz2 extension module.",
            "macos": "macOS's own libbz2, linked by the framework and never copied.",
        },
    ),
    "xz": (
        "XZ Utils",
        "public domain",
        "https://tukaani.org/xz/",
        "xz-utils",
        {
            "windows": "liblzma, compiled into the backend's lzma extension module. The "
            "COPYING below is this release's: liblzma is in the public domain, and the GNU "
            "licenses it mentions cover the command line tools, which Afterglow does not "
            "ship.",
            "macos": "liblzma, built by the installer and compiled into the framework's lzma "
            "extension module. The COPYING below is XZ Utils 5.2.5's, one URL newer than the "
            "5.2.3 the installer builds; the two say the same thing, that liblzma is in the "
            "public domain, and the GNU licenses the text mentions cover the command line "
            "tools, which Afterglow does not ship.",
        },
    ),
    "sqlite": (
        "SQLite",
        "public domain",
        "https://sqlite.org",
        "sqlite",
        {
            "windows": "Frozen as sqlite3.dll.",
            "macos": "Built by the installer and linked into the framework, which "
            "packaging/build.sh freezes.",
        },
    ),
    "expat": (
        "Expat",
        "MIT",
        "https://libexpat.github.io",
        "expat",
        {
            "windows": "Compiled into the backend's pyexpat extension module, from the copy "
            "in CPython's source tree (Modules/expat).",
            "macos": "Compiled into the framework's pyexpat extension module, from the copy "
            "in CPython's source tree (Modules/expat).",
        },
    ),
    "libffi": (
        "libffi",
        "MIT",
        "https://github.com/libffi/libffi",
        "libffi",
        {
            "windows": "Frozen as libffi-8.dll, the _ctypes backend.",
            "macos": "macOS's own libffi, linked by the framework and never copied.",
        },
    ),
    "mpdecimal": (
        "mpdecimal",
        "BSD-2-Clause",
        "https://www.bytereef.org/mpdecimal/",
        "mpdecimal",
        {
            "windows": "Compiled into the backend's decimal extension module, from the copy "
            "in CPython's source tree (Modules/_decimal/libmpdec).",
            "macos": "Compiled into the framework's decimal extension module, from the copy "
            "in CPython's source tree (Modules/_decimal/libmpdec).",
        },
    ),
}
RUNTIME_ORDER = ("openssl", "zlib", "bzip2", "xz", "sqlite", "expat", "libffi", "mpdecimal")
# What a platform's CPython links from the operating system instead of shipping it. On a
# Mac the python.org installer builds no zlib, bzip2 or libffi: the framework links the
# SDK's /usr/lib copies, which are used and never copied into the app.
SYSTEM_LIBS = {
    "Windows": frozenset(),
    "macOS": frozenset({"zlib", "bzip2", "libffi"}),
}
# The C++ runtime the Windows CPython build links: shipped with the backend as
# vcruntime140.dll and vcruntime140_1.dll, and not a text file Microsoft licenses.
MSVC = (
    "Microsoft VC++ runtime",
    "-",
    "Microsoft redistributable",
    "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist",
    "MSVC-runtime",
    "Frozen as vcruntime140.dll and vcruntime140_1.dll.",
)

# Packages whose wheel carries no license file of its own: (license, source URL, folder in
# licenses/, note). Everything else is read from the wheel, so nothing here can go stale.
VENDORED = {
    "pyobjc-core": (
        "MIT",
        "https://github.com/ronaldoussoren/pyobjc",
        "pyobjc",
        "The pyobjc-core wheel carries no license file: this is PyObjC's own text, from the "
        "pyobjc-framework-Cocoa 13.1 wheel (the same project and license).",
    ),
    "pyobjc-framework-libdispatch": (
        "MIT",
        "https://github.com/ronaldoussoren/pyobjc",
        "pyobjc",
        "The pyobjc-framework-libdispatch wheel carries no license file: this is PyObjC's own "
        "text, from the pyobjc-framework-Cocoa 13.1 wheel (the same project and license).",
    ),
}

# Libraries a wheel compiles in, in front of the Python package's own code, whose license
# file no artifact carries: the wheel's license files cover the Python code, and these are
# the C or Rust code inside the same extension module. (A wheel that does carry its bundled
# libraries' texts, like NumPy's and Pillow's, needs nothing here: those are wheel files,
# and the generator prints them with the rest.) Per package key, what it compiles in:
# (name, version, license, source URL, folder in licenses/, what it is and where the version
# comes from).
BUNDLED = {
    "pyyaml": (
        (
            "LibYAML",
            "0.2.6",
            "MIT",
            "https://github.com/yaml/libyaml",
            "libyaml",
            "PyYAML's _yaml extension module is a thin binding around LibYAML's C parser and "
            "emitter, and the Windows and macOS wheels compile that library in. The version "
            "is PyYAML 6.0.4's: the workflow that builds its release wheels clones LibYAML at "
            "that ref (.github/workflows/ci.yaml's LIBYAML_REF).",
        ),
    ),
    "watchfiles": (
        (
            "PyO3",
            "0.29.0",
            "MIT OR Apache-2.0",
            "https://github.com/PyO3/pyo3",
            "pyo3",
            "watchfiles' extension module is Rust, built with PyO3, the Rust bindings to "
            "CPython, so PyO3's machine code is in the library that ships. The version is "
            "watchfiles 1.3.0's: its Cargo.lock pins pyo3 0.29.0.",
        ),
    ),
}

# npm production packages whose published tarball carries no license file and whose
# repository carries none either: (license, source URL, folder in licenses/, note). A
# production package that leaves the lock with no text and no entry here stops the
# generator, so a package cannot ship in the app with nothing said about its license.
NPM_FALLBACKS = {
    "lazy-val": (
        "MIT",
        "https://github.com/develar/lazy-val",
        "lazy-val",
        "lazy-val publishes no license file, in the tarball or in its repository: the MIT "
        "text below is the license its package.json names (\"license\": \"MIT\"), with the "
        "copyright holder its author field gives. Upstream states no year, so neither does "
        "the notice.",
    ),
}

# The StdUtils plug-in's header, in electron-builder's NSIS resources: electron-builder
# writes this file into the script it compiles into Afterglow-Setup.exe, and the plug-in it
# calls is the one its NSIS build carries. Its header comment is the plug-in's notice, so
# the generator reproduces that text rather than a copy somebody retyped.
STDUTILS_NSH = ELECTRON / "node_modules" / "app-builder-lib" / "templates" / "nsis" / "include" / "StdUtils.nsh"

# The web fonts shipped in electron/settings/renderer/fonts (and in web/shared/fonts):
# each one's license file sits next to it. (name, license, URL)
FONTS = (
    ("Inter", "OFL-1.1", "https://github.com/rsms/inter"),
    ("Nunito", "OFL-1.1", "https://github.com/googlefonts/nunito"),
    ("Newsreader", "OFL-1.1", "https://github.com/productiontype/Newsreader"),
    ("Hedvig Letters Serif", "OFL-1.1", "https://github.com/KanonFoundry/HedvigLetters"),
    ("Roboto Condensed", "OFL-1.1", "https://github.com/googlefonts/roboto-2"),
    ("TeX Gyre Heros", "LPPL-1.3c", "https://www.gust.org.pl/projects/e-foundry/tex-gyre"),
)
# The file each font's license came as, next to the woff2 files.
FONT_LICENSE_FILES = {"OFL-1.1": ("OFL.txt",), "LPPL-1.3c": ("GUST-FONT-LICENSE.txt",)}
# Texts a font's license file points at, which no font folder carries: (file, path).
FONT_EXTRA_FILES = {"TeX Gyre Heros": (("LPPL-1.3c.txt", LICENSES / "LPPL-1.3c.txt"),)}
FONT_NOTES = {
    "Hedvig Letters Serif": (
        "Latin subsets, shipped as woff2 files in web/shared/fonts and used by the Vinyl look."
    ),
    "TeX Gyre Heros": (
        "A Latin subset, shipped as a woff2 file in electron/settings/renderer/fonts and "
        "used by the Settings window's headings. Its GUST Font License is the LaTeX Project "
        "Public License 1.3c with GUST's request about renaming derived fonts; the license "
        "itself follows in full."
    ),
}
FONTS_DIR = ELECTRON / "settings" / "renderer" / "fonts"

# The license files the web views ship, and the entries they belong to. The generator
# scans web/ for them and stops when it finds one that is not here, so a new one cannot
# be missed; the fonts' own files are already covered by FONTS above.
# (path, entry name, license, source URL, note)
WEB_NOTICES = {
    "web/shared/icons/LICENSE": (
        "Lucide Icons",
        "ISC AND MIT",
        "https://lucide.dev",
        "The web views' icons: Lucide's SVG set, ISC licensed, including the icons Lucide "
        "in turn derives from Feather, MIT licensed. Both texts are in the file below.",
    ),
    "web/shared/third-party/stanza-LICENSE.txt": (
        "Stanza",
        "MIT",
        "https://github.com/Rayhanson-Git/stanza",
        "The Liquid, Map and Notifications views are ports of Stanza's SwiftUI styles "
        "(revision a98885b). What they repeat is Stanza's geometry, spacing and timing, "
        "which is what the MIT License below allows; no Stanza asset or artwork ships.",
    ),
}
WEB_LICENSE_FILE = re.compile(r"(LICEN[CS]E|COPYING|NOTICE|OFL)", re.IGNORECASE)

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


@dataclass(frozen=True)
class Target:
    """One platform the app is built for, as a pip target and the pins it installs."""

    key: str
    label: str
    platform: str  # what a reader calls it: "Windows" or "macOS"
    pip_platform: str
    requirements: str


TARGETS = (
    Target("windows-amd64", "Windows", "Windows", "win_amd64", WINDOWS_PINS),
    # macos-latest (Apple Silicon) and macos-15-intel: packaging/build.sh freezes the
    # interpreter it runs on, so the release builds both.
    Target("macos-arm64", "macOS (Apple Silicon)", "macOS", "macosx_11_0_arm64", MAC_PINS),
    Target("macos-x86_64", "macOS (Intel)", "macOS", "macosx_11_0_x86_64", MAC_PINS),
)
TARGET_BY_KEY = {target.key: target for target in TARGETS}


@dataclass
class Component:
    """A library a package's wheel compiles in, whose own text no wheel carries."""

    name: str
    version: str
    license: str
    url: str
    files: list[tuple[str, str]] = field(default_factory=list)  # (file name, full text)
    note: str | None = None


@dataclass
class Entry:
    """One line of the notices, and the license files it is filed with."""

    name: str
    version: str
    license: str
    url: str
    files: list[tuple[str, str]] = field(default_factory=list)  # (file name, full text)
    # Files that are not the same on every platform, as (platform label, file name, text):
    # a file only some builds carry, or one whose text differs between them. Every other
    # file is in `files`, printed once for all platforms.
    platform_files: list[tuple[str, str, str]] = field(default_factory=list)
    note: str | None = None
    # Native code the package compiles in, listed under it, each with its own texts.
    components: list[Component] = field(default_factory=list)

    def text_count(self) -> int:
        return len(self.files) + len(self.platform_files) + sum(
            len(component.files) for component in self.components
        )


def norm(name: str) -> str:
    """The same name however it is spelled: winrt-Windows.Media.Control, fastapi, PyYAML."""
    return re.sub(r"[-_.]+", "-", name.strip()).strip("-").lower()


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
    "targets" is the platforms that install the package, from the file that pins it.
    """
    packages: dict[str, dict] = {}
    for relative in (REQUIREMENTS, WINDOWS_PINS, MAC_PINS):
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
        package["targets"] = [
            target for target in TARGETS if target.requirements in package["pinned_in"]
        ]
        if not package["targets"]:
            raise SystemExit(
                f"{package['name']} is only in {', '.join(package['pinned_in'])}, which installs "
                "it on no platform. Pin it in a build file."
            )
    return packages


# --- the wheels -------------------------------------------------------------------------------


class MissingWheel(SystemExit):
    """A pinned wheel is not in the cache and downloads are off (--offline)."""


def wheel_cache() -> Path:
    """Where the pinned wheels are kept between runs: one folder per target."""
    root = os.environ.get("AFTERGLOW_NOTICES_WHEELS")
    if root:
        return Path(root)
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "afterglow-notices-wheels"


def _wheel_version(version: str) -> str:
    """A pin's version as a wheel filename spells it: winrt's "4!10.0.28000.2957" drops the epoch."""
    return version.split("!", 1)[-1]


def cached_wheel(target: Target, name: str, version: str) -> Path | None:
    folder = wheel_cache() / target.key
    if not folder.is_dir():
        return None
    wanted = norm(name)
    for path in sorted(folder.glob("*.whl")):
        parts = path.name.split("-")
        if len(parts) < 5:
            continue
        # The filename's version is the pin's, with or without the epoch winrt's pins carry.
        if norm(parts[0]) == wanted and parts[1] in {version, _wheel_version(version)}:
            return path
    return None


def fetch_wheel(target: Target, name: str, version: str, offline: bool) -> Path:
    """The pinned wheel for this target, downloaded once into the cache."""
    found = cached_wheel(target, name, version)
    if found:
        return found
    folder = wheel_cache() / target.key
    hint = (
        f"{name} {version} for {target.label} is not in the wheel cache "
        f"({folder}). Run tools/build_notices.py once without --offline, with network, "
        "to fill it."
    )
    if offline:
        raise MissingWheel(hint)
    folder.mkdir(parents=True, exist_ok=True)
    command = [
        sys.executable,
        "-m",
        "pip",
        "download",
        "--quiet",
        "--disable-pip-version-check",
        "--only-binary=:all:",
        "--no-deps",
        "--platform",
        target.pip_platform,
        "--python-version",
        ".".join(CPYTHON.split(".")[:2]),
        "--dest",
        str(folder),
        f"{name}=={version}",
    ]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().splitlines()[-1:]
        raise SystemExit(
            f"pip could not download {name} {version} for {target.label} "
            f"({target.pip_platform}): {' '.join(detail)}"
        )
    found = cached_wheel(target, name, version)
    if found is None:
        raise SystemExit(f"{name} {version}: pip downloaded it but no wheel for it is in {folder}")
    return found


def read_text(path: Path) -> str:
    """A license file as text: UTF-8, no CRLF, no blank lines bolted on the ends."""
    return as_text(path.read_bytes())


def as_text(data: bytes) -> str:
    text = data.decode("utf-8", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def label_of(path: str) -> str:
    """A license file's name without the machine-specific dist-info folder."""
    return re.sub(r"^[^/]*\.dist-info/", "", str(path).replace("\\", "/"))


def wheel_metadata(wheel: Path) -> tuple[email.message.Message, str]:
    """The wheel's METADATA (its license metadata) and its dist-info folder name."""
    with zipfile.ZipFile(wheel) as archive:
        for name in archive.namelist():
            if name.endswith(".dist-info/METADATA"):
                message = email.parser.BytesParser().parsebytes(archive.read(name))
                return message, name.rsplit("/", 1)[0]
    raise SystemExit(f"{wheel.name}: no .dist-info/METADATA, so its license metadata is unreadable")


def wheel_texts(wheel: Path) -> tuple[email.message.Message, list[tuple[str, str]], list[str]]:
    """Every license file the wheel carries, in full, once each, and the declared ones.

    Three sources, because packages disagree about how to ship them: the files the
    metadata declares (Core Metadata's License-File), everything under
    *.dist-info/licenses/ (where PEP 639 puts them), and any LICENSE / COPYING / NOTICE
    file anywhere in the wheel. Declaring a file the wheel does not carry is an error:
    that is how a package ends up in the notices without its text.

    The third value is the label of each declared file, in the metadata's order: the
    notices must carry every one of them under the name the wheel declares, and
    licenses/declared-files.json records them so a test can check that without the wheel.
    """
    with zipfile.ZipFile(wheel) as archive:
        names = [name for name in archive.namelist() if not name.endswith("/")]
        message, dist_info = None, ""
        for name in names:
            if name.endswith(".dist-info/METADATA"):
                message = email.parser.BytesParser().parsebytes(archive.read(name))
                dist_info = name.rsplit("/", 1)[0] + "/"
                break
        if message is None:
            raise SystemExit(f"{wheel.name}: no .dist-info/METADATA, so its license list is unreadable")
        declared = [value.strip() for value in message.get_all("License-File") or [] if value.strip()]
        licenses = dist_info + "licenses/"
        found: dict[str, str] = {}
        declared_labels: list[str] = []

        def take(path: str) -> None:
            text = as_text(archive.read(path))
            if text:
                found[label_of(path)] = text

        for value in declared:
            for candidate in (licenses + value, value, dist_info + value):
                if candidate in names:
                    take(candidate)
                    declared_labels.append(label_of(candidate))
                    break
            else:
                raise SystemExit(
                    f"{wheel.name}: its metadata declares the license file {value!r}, which the "
                    "wheel does not carry. Fix the wheel or add the text to licenses/ and "
                    "VENDORED in tools/build_notices.py."
                )
        for name in names:
            if name.startswith(licenses):
                take(name)
        for name in names:
            if LICENSE_FILE.match(name.rsplit("/", 1)[-1]):
                take(name)

    seen: set[str] = set()
    files: list[tuple[str, str]] = []
    for label in sorted(found):
        text = found[label]
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if digest in seen:  # a wheel often carries the same text twice
            continue
        seen.add(digest)
        files.append((label, text))
    return message, files, declared_labels


def license_of(metadata: email.message.Message) -> str:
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


def url_of(metadata: email.message.Message) -> str:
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


# --- Python: what the packaged backend ships -------------------------------------------------


def vendored_texts(folder: str) -> list[tuple[str, str]]:
    """The texts in licenses/<folder>: reference copies of what no wheel carries."""
    directory = LICENSES / folder
    if not directory.is_dir():
        raise SystemExit(
            f"licenses/{folder} is missing: it holds the license text of a component that "
            "cannot be read from a wheel. See licenses/README.md."
        )
    # A folder may also hold a record rather than a text (CPython's externals.json):
    # those are data for the generator, not something to reproduce in the notices.
    return [
        (path.name, read_text(path))
        for path in sorted(directory.iterdir())
        if path.is_file() and path.suffix.lower() != ".json"
    ]


def platform_label(keys: list[str]) -> str:
    """What to call a group of targets: "Windows", "macOS", or both."""
    names = [TARGET_BY_KEY[key].label for key in keys]
    if set(names) == {"macOS (Apple Silicon)", "macOS (Intel)"}:
        return "macOS"  # both Mac builds carry this same file
    return " and ".join(names)


def split_by_platform(
    per_target: dict[str, list[tuple[str, str]]],
) -> tuple[list[tuple[str, str]], list[tuple[str, str, str]]]:
    """(files every platform carries identically, files that are per platform).

    Most wheels carry the same texts on every platform and the whole entry is printed
    once. Where they differ (NumPy's and Pillow's macOS builds bundle different libraries
    from their Windows ones) only those files are labelled [Windows] / [macOS], so a reader
    is never left guessing which build has which, and the shared files are not repeated.
    """
    order: list[str] = []
    texts: dict[str, dict[str, str]] = {}
    for target in TARGETS:
        for label, body in per_target.get(target.key, ()):
            if label not in texts:
                texts[label] = {}
                order.append(label)
            texts[label][target.key] = body
    platforms = {target.key for target in TARGETS} & set(per_target)
    shared: list[tuple[str, str]] = []
    differing: list[tuple[str, str, str]] = []
    for label in order:
        present = texts[label]
        bodies = set(present.values())
        if set(present) == platforms and len(bodies) == 1:
            shared.append((label, present[next(iter(platforms))]))
            continue
        groups: list[tuple[list[str], str]] = []
        for target in TARGETS:
            body = present.get(target.key)
            if body is None:
                continue
            for keys, other in groups:
                if other == body:
                    keys.append(target.key)
                    break
            else:
                groups.append(([target.key], body))
        differing.extend((platform_label(keys), label, body) for keys, body in groups)
    return shared, differing


def python_entry(key: str, package: dict, offline: bool) -> tuple[Entry, dict[str, set[str]]]:
    """One package's entry, and the texts of each license file its wheels declare."""
    per_target: dict[str, list[tuple[str, str]]] = {}
    metadata: list[tuple[str, str]] = []
    declared: dict[str, set[str]] = {}
    for target in package["targets"]:
        wheel = fetch_wheel(target, package["name"], package["version"], offline)
        message, files, declared_here = wheel_texts(wheel)
        version = (message.get("Version") or "").strip()
        if version and version not in {package["version"], _wheel_version(package["version"])}:
            raise SystemExit(
                f"{package['name']}: the pin says {package['version']} but the wheel "
                f"{wheel.name} is {version}. Its license files belong to that version."
            )
        kept = {label for label, _ in files}
        dropped = [label for label in declared_here if label not in kept]
        if dropped:
            raise SystemExit(
                f"{package['name']}: {wheel.name} declares {', '.join(dropped)}, whose text "
                "another file in the wheel repeats word for word, so the notices would not "
                "carry it under the name the wheel declares. Give it its own heading."
            )
        carried = dict(files)
        for label in declared_here:
            # A declared file may differ per platform (NumPy's licenses/LICENSE.txt does):
            # the notices print each distinct text, so the manifest records each one.
            declared.setdefault(label, set()).add(carried[label])
        per_target[target.key] = files
        metadata.append((license_of(message), url_of(message)))

    license_, url = metadata[0]
    if len({(license_, url)} | set(metadata)) > 1:
        raise SystemExit(
            f"{package['name']}: its wheels disagree about the license or the source URL "
            f"({metadata}). Say which in VENDORED, or print it per platform."
        )
    note = None
    if not any(per_target.values()):
        vendored = VENDORED.get(key)
        if vendored is None:
            raise SystemExit(
                f"{package['name']} {package['version']} ships no license file. Put its text in "
                "licenses/ and add it to VENDORED, so the notices can carry it."
            )
        fallback_license, fallback_url, folder, note = vendored
        license_, url = license_ or fallback_license, url or fallback_url
        files = vendored_texts(folder)
        return Entry(package["name"], package["version"], license_, url, files, note=note), declared

    shared, differing = split_by_platform(per_target)
    if not differing:
        return Entry(package["name"], package["version"], license_, url, shared), declared
    return (
        Entry(
            package["name"],
            package["version"],
            license_,
            url,
            shared,
            differing,
            note=(
                "The Windows and macOS wheels of this release bundle different libraries, so "
                "the files marked [Windows] or [macOS] differ between the two builds; both are "
                "below, and the rest are the same on each."
            ),
        ),
        declared,
    )


def bundled_components(key: str) -> list[Component]:
    """The native libraries a pinned package's wheel compiles in, from BUNDLED."""
    return [
        Component(name, version, license_, url, vendored_texts(folder), note)
        for name, version, license_, url, folder, note in BUNDLED.get(key, ())
    ]


def python_entries(offline: bool) -> tuple[list[Entry], list[Entry], dict[str, dict[str, set[str]]]]:
    """(what ships, build tooling, declared license files) for every pinned package."""
    shipped, tooling = [], []
    declared: dict[str, dict[str, set[str]]] = {}
    for key, package in sorted(python_pins().items()):
        entry, texts = python_entry(key, package, offline)
        entry.components = bundled_components(key)
        if texts:
            declared[key] = texts
        (tooling if key in BUILD_ONLY else shipped).append(entry)
    return shipped, tooling, declared


# --- the C libraries the bundled CPython links ------------------------------------------------


def externals() -> dict:
    """licenses/CPython/externals.json: what the pinned CPython links, per platform."""
    if not EXTERNALS.is_file():
        raise SystemExit(
            f"{EXTERNALS} is missing: it records the C libraries CPython {CPYTHON} links. "
            "Run tools/build_notices.py --refresh-externals (it needs network)."
        )
    data = json.loads(EXTERNALS.read_text(encoding="utf-8"))
    recorded = data.get("cpython")
    if recorded != CPYTHON:
        raise SystemExit(
            f"{EXTERNALS} describes CPython {recorded} but the notices are pinned to {CPYTHON}. "
            "Run tools/build_notices.py --refresh-externals."
        )
    return data


def fetch_text(path: str) -> str:
    """One file out of the pinned CPython release's source tree (network)."""
    url = CPYTHON_SOURCE.format(version=CPYTHON, path=path)
    try:
        with urllib.request.urlopen(url, timeout=60) as response:  # noqa: S310 - fixed https URL
            return response.read().decode("utf-8", errors="replace")
    except OSError as error:
        raise SystemExit(f"could not read {url}: {error}") from error


def sqlite_release(version: str) -> str:
    """CPython's external tags carry the archive's extra digit: sqlite-3.49.1.0 is SQLite 3.49.1."""
    return version[:-2] if re.fullmatch(r"\d+\.\d+\.\d+\.0", version) else version


def refresh_externals() -> int:
    """Rewrite licenses/CPython/externals.json from the pinned CPython's own build files.

    The versions are the ones CPython's build machine actually compiles and links, so they
    are read from what that build reads, not from a list somebody typed: PCbuild's
    get_externals.bat for the Windows build, Mac/BuildScript/build-installer.py for the
    python.org installer, and the version macros of the two libraries CPython carries in
    its own source tree (Expat, mpdecimal).
    """
    bat = fetch_text("PCbuild/get_externals.bat")
    installer = fetch_text("Mac/BuildScript/build-installer.py")
    expat = fetch_text("Modules/expat/expat.h")
    mpdecimal = fetch_text("Modules/_decimal/libmpdec/mpdecimal.h")

    windows: dict[str, str] = {}
    for line in bat.splitlines():
        match = re.search(r"set libraries=%libraries%\s+([A-Za-z0-9][A-Za-z0-9.-]*)\s*$", line)
        if not match:
            continue
        item = re.match(r"(?P<name>[A-Za-z0-9][A-Za-z0-9-]*?)-(?P<version>\d[0-9.]*)$", match.group(1))
        if item and item.group("name") in RUNTIME:
            windows[item.group("name")] = sqlite_release(item.group("version"))
    macos: dict[str, str] = {}
    for name, version in re.findall(r'name="([A-Za-z][A-Za-z ]*) ([\w.]+)"', installer):
        key = name.lower().replace(" ", "")
        if key in RUNTIME:
            macos[key] = version

    major = re.search(r"#define\s+XML_MAJOR_VERSION\s+(\d+).*?#define\s+XML_MINOR_VERSION\s+(\d+).*?"
                      r"#define\s+XML_MICRO_VERSION\s+(\d+)", expat, re.S)
    decimal = re.search(r'#define\s+MPD_VERSION\s+"([\d.]+)"', mpdecimal)
    if not major or not decimal:
        raise SystemExit("could not read Expat's or mpdecimal's version out of CPython's source")
    carried = {
        "expat": ".".join(group.lstrip("0") or "0" for group in major.groups()),
        "mpdecimal": decimal.group(1),
    }

    for platform, versions in (("Windows", windows), ("macOS", macos)):
        missing = [
            key
            for key in RUNTIME_ORDER
            if key not in versions and key not in carried and key not in SYSTEM_LIBS[platform]
        ]
        if missing:
            raise SystemExit(
                f"CPython {CPYTHON}'s {platform} build no longer says which "
                f"{', '.join(missing)} it links: read its build files and update RUNTIME."
            )
    data = {
        "_provenance": [
            f"Windows: the external libraries CPython's PCbuild fetches for the build, from "
            f"{CPYTHON_SOURCE.format(version=CPYTHON, path='PCbuild/get_externals.bat')} "
            f"(the 'set libraries=' lines); python.exe's folder carries what it builds.",
            f"macOS: the libraries the python.org installer builds, from "
            f"{CPYTHON_SOURCE.format(version=CPYTHON, path='Mac/BuildScript/build-installer.py')} "
            f"(library_recipes()). That script builds no copy of zlib, bzip2 or libffi: those "
            f"are macOS's own (/usr/lib), used and never copied into the app, so they are "
            f"not listed here.",
            f"Expat and mpdecimal are not fetched or built: CPython's source tree carries them "
            f"({CPYTHON_SOURCE.format(version=CPYTHON, path='Modules/expat/expat.h')}, "
            f"{CPYTHON_SOURCE.format(version=CPYTHON, path='Modules/_decimal/libmpdec/mpdecimal.h')}), "
            f"and the versions are read from their own macros.",
            "Regenerate with: python tools/build_notices.py --refresh-externals",
        ],
        "cpython": CPYTHON,
        "windows": {key: value for key, value in sorted({**carried, **windows}.items())},
        "macos": {key: value for key, value in sorted({**carried, **macos}.items())},
    }
    EXTERNALS.parent.mkdir(parents=True, exist_ok=True)
    EXTERNALS.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {EXTERNALS}")
    return 0


def runtime_entries(platform: str) -> list[Entry]:
    """The C libraries one platform's CPython links, in a fixed order."""
    versions = externals()[platform]
    entries = []
    for key in RUNTIME_ORDER:
        if key not in versions:
            continue  # the platform links the system's copy: the section says so
        name, license_, url, folder, notes = RUNTIME[key]
        entries.append(
            Entry(name, versions[key], license_, url, vendored_texts(folder), note=notes[platform])
        )
    if platform == "windows":
        name, version, license_, url, folder, note = MSVC
        entries.append(Entry(name, version, license_, url, vendored_texts(folder), note=note))
    return entries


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
    path = ELECTRON / "package-lock.json"
    if not path.is_file():
        raise SystemExit(f"{path} is missing: it is what says which npm packages ship.")
    return json.loads(path.read_text(encoding="utf-8"))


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


def npm_texts(name: str, directory: Path) -> tuple[list[tuple[str, str]], str | None]:
    """A package's license files, or the fallback text licenses/ holds for it.

    npm packages are published from a folder that often leaves the license file out, and a
    few publish none in their repository either: lazy-val is one. Those get their text from
    licenses/ (NPM_FALLBACKS says which folder, and why). A package that has neither is an
    error rather than an entry with no text, so nothing ships with its license unstated.
    """
    files = npm_license_texts(directory)
    if files:
        return files, None
    fallback = NPM_FALLBACKS.get(norm(name))
    if fallback is None:
        raise SystemExit(
            f"{name} publishes no license file (as {directory.name}) and licenses/ has no "
            "text for it. Put its text in licenses/ and add it to NPM_FALLBACKS in "
            "tools/build_notices.py, so the notices can carry it."
        )
    _, _, folder, note = fallback
    return vendored_texts(folder), note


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
        files, note = npm_texts(package["name"], directory)
        # A package that publishes no text also tends to leave the license or the URL out
        # of its package.json: the fallback that carries its text carries those too.
        fallback_license, fallback_url = NPM_FALLBACKS.get(norm(package["name"]), ("", ""))[:2]
        entries.append(
            Entry(
                package["name"],
                package["version"],
                npm_license(data) or fallback_license,
                npm_url(data) or fallback_url,
                files,
                note=note,
            )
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


def stdutils_header() -> str:
    """The plug-in's own notice: the header comment of the .nsh electron-builder ships."""
    if not STDUTILS_NSH.is_file():
        raise SystemExit(
            f"{STDUTILS_NSH} is missing: its header is the StdUtils plug-in's notice, as "
            "electron-builder writes it into the installer script. Run npm ci in electron/ "
            "(see this file's docstring)."
        )
    header: list[str] = []
    for line in read_text(STDUTILS_NSH).split("\n"):
        if not line.startswith("#"):
            break
        header.append(line)
    text = "\n".join(header).strip("\n")
    if "StdUtils" not in text or "Lesser General Public" not in text:
        raise SystemExit(
            f"{STDUTILS_NSH}: its header no longer says what StdUtils is and which license it "
            "is under. Read it and update licenses/StdUtils/ and tools/build_notices.py."
        )
    return text


def installer_entries() -> list[Entry]:
    """The Windows installer's own third-party code: the StdUtils plug-in NSIS embeds.

    The .dmg is made by electron-builder with macOS's tools, so only the Windows build has
    a component of its own. StdUtils is called from the one-click installer's script to
    start Afterglow when the installer finishes (electron/package.json's nsis options), and
    its author's clarification to the LGPL is what lets the installer carry it verbatim.
    """
    texts = dict(vendored_texts("StdUtils"))
    files = [("StdUtils.nsh", stdutils_header())]
    # The plug-in's own notice, then the notice of the Base64 code it embeds, then the
    # license the plug-in is under.
    wanted = {
        "NOTICE.txt": "the plug-in's notice",
        "Base64-NOTICE.txt": "the notice of the Base64 encoder/decoder it embeds",
        "LGPL-2.1.txt": "the license it is under",
    }
    for label, what in wanted.items():
        if label not in texts:
            raise SystemExit(f"licenses/StdUtils/{label} is missing: it is {what}.")
        files.append((label, texts[label]))
    return [
        Entry(
            "StdUtils",
            "-",
            "LGPL-2.1",
            "https://github.com/lordmulder/stdutils",
            files,
            note=(
                "The NSIS plug-in Afterglow-Setup.exe carries: electron-builder's installer "
                "script calls it (StdUtils.ExecShellAsUser, from its StartApp macro) to open "
                "the installed Afterglow as the logged-in user when the installer finishes. "
                "Its notice, "
                "the header of the .nsh file electron-builder writes into that script, and "
                "the GNU Lesser General Public License 2.1 in full are below, with the "
                "clarification the plug-in's author adds to it: an installer that embeds the "
                "plug-in verbatim, through the NSIS plug-in interface, is \"a work that uses "
                "the Library\" and not a derivative of it. The plug-in also embeds a Base64 "
                "encoder/decoder that began in the Apache HTTP server project, and those "
                "terms require a binary distribution to reproduce that code's copyright "
                "notice, conditions and disclaimer: they are below too, as the plug-in's "
                "author reproduces them. The plug-in reports its own version at build time "
                "(StdUtils.GetLibVersion), so none is named here."
            ),
        )
    ]


def font_entries() -> list[Entry]:
    """The shipped web fonts, each with the license file that ships beside it."""
    entries = []
    for name, license_, url in FONTS:
        files = []
        for file_name in FONT_LICENSE_FILES[license_]:
            path = FONTS_DIR / file_name
            if not path.is_file():
                raise SystemExit(f"{name}: {path} is missing, so its license cannot be read")
            files.append((file_name, read_text(path)))
        for file_name, path in FONT_EXTRA_FILES.get(name, ()):
            if not path.is_file():
                raise SystemExit(f"{name}: {path} is missing, so its license cannot be read")
            files.append((file_name, read_text(path)))
        note = FONT_NOTES.get(
            name,
            "A Latin subset, shipped as a woff2 file in electron/settings/renderer/fonts "
            "and used by the Settings window's typefaces.",
        )
        entries.append(Entry(name, "-", license_, url, files, note=note))
    return entries


def web_entries() -> list[Entry]:
    """The license files under web/, each filed under the entry that owns it.

    The views are plain files, not packages, so the list of them is a table. Anything in
    web/ that looks like a license and is not in the table (and is not a font's own file,
    which section 5 already carries) stops the generator: a new license cannot arrive in
    the app unnoticed.
    """
    if not WEB_FOLDER.is_dir():
        raise SystemExit(f"{WEB_FOLDER} is missing")
    covered = {
        read_text(FONTS_DIR / file_name)
        for file_names in FONT_LICENSE_FILES.values()
        for file_name in file_names
        if (FONTS_DIR / file_name).is_file()
    }
    entries: dict[str, Entry] = {}
    for path in sorted(WEB_FOLDER.rglob("*")):
        if not path.is_file() or not WEB_LICENSE_FILE.search(path.name):
            continue
        if read_text(path) in covered:
            continue  # a copy of a font's own license file, already in section 5
        relative = path.relative_to(REPO).as_posix()
        known = WEB_NOTICES.get(relative)
        if known is None:
            raise SystemExit(
                f"{relative} is a license file under web/ that the notices do not describe. "
                "Add it to WEB_NOTICES in tools/build_notices.py."
            )
        name, license_, url, note = known
        entries[relative] = Entry(name, "-", license_, url, [(path.name, read_text(path))], note=note)
    missing = [path for path in WEB_NOTICES if path not in entries]
    if missing:
        raise SystemExit(f"WEB_NOTICES names {', '.join(missing)}, which is not in the repository")
    return [entries[path] for path in WEB_NOTICES]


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
    """One license file, in full, fenced so its start and end are obvious.

    Split on newlines alone, not with str.splitlines(): a form feed is a page break in a
    license text (Pillow's LICENSE has one in the GPL), not a line to drop.
    """
    stream.append(f"  ~~~ {label} ~~~")
    stream.extend(text.split("\n"))
    stream.append("  ~~~")
    stream.append("")


def bundled(stream: list[str], component: Component) -> None:
    """A library the package compiles in, filed under the package that carries it."""
    if not component.license or not component.url or not component.files:
        raise SystemExit(
            f"{component.name}: a bundled component needs a license, a source URL and its "
            "text: add it to BUNDLED in tools/build_notices.py and its text to licenses/."
        )
    if stream and stream[-1] != "":
        stream.append("")
    stream.append(
        f"    Bundled: {component.name} {component.version or '-'} | {component.license} | "
        f"{component.url}"
    )
    if component.note:
        wrapped = textwrap.wrap(
            component.note, WIDTH - 6, break_long_words=False, break_on_hyphens=False
        )
        stream.extend("      " + line for line in wrapped)
    stream.append("")
    for label, text in component.files:
        license_block(stream, f"{component.name} {label}", text)


def entry(stream: list[str], item: Entry) -> None:
    if not item.license or not item.url:
        raise SystemExit(
            f"{item.name}: no license or no source URL; add it to VENDORED, or fix the "
            "package's metadata"
        )
    if not item.text_count() and not item.note:
        raise SystemExit(f"{item.name}: no license text and no note saying where it ships")
    stream.append(f"  {item.name} {item.version or '-'} | {item.license} | {item.url}")
    if item.note:
        wrapped = textwrap.wrap(item.note, WIDTH - 4, break_long_words=False, break_on_hyphens=False)
        stream.extend("    " + line for line in wrapped)
    stream.append("")
    for label, text in item.files:
        license_block(stream, label, text)
    for platform, label, text in item.platform_files:
        license_block(stream, f"[{platform}] {label}", text)
    for component in item.components:
        bundled(stream, component)


def afterglow_text() -> str:
    return read_text(REPO / "LICENSE")


def geonames_attribution() -> str:
    """The credit tools/build_places.py records in the place data's metadata (AG70)."""
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))
    from tools.build_places import ATTRIBUTION

    return ATTRIBUTION


def build(offline: bool = False) -> tuple[str, dict]:
    stream: list[str] = []
    heading(stream, "Afterglow third-party notices")
    paragraph(
        stream,
        "Afterglow is MIT licensed. It ships with other people's software: the desktop app "
        "runs Electron, and Chromium inside it, and draws its windows in five web fonts and "
        "Lucide's icons; three of its views are ports of Stanza's styles; the Windows "
        "installer embeds the StdUtils NSIS plug-in; the backend is a frozen CPython with "
        "the Python packages below; the Map view draws place data from GeoNames. Everything "
        "that ships, and the tools that put it together, is listed here with its license.",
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
        "Afterglow ships a Windows build and two Mac builds, and they do not carry identical "
        "third-party code: the Mac builds freeze python.org's CPython rather than PCbuild's, "
        "and NumPy's and Pillow's macOS wheels bundle different libraries from their Windows "
        "ones. Where that changes a license, the files are labelled [Windows] or [macOS] and "
        "each build's own text is here; where the platforms carry the same files, they are "
        "reproduced once.",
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

    heading(stream, "3. The Windows installer: NSIS and its StdUtils plug-in")
    paragraph(
        stream,
        "The Windows build ships as Afterglow-Setup.exe, an installer NSIS (Nullsoft "
        "Scriptable Install System) makes out of electron-builder's script. It is one click, "
        "with no options to choose, and it starts Afterglow when it finishes "
        "(electron/package.json's nsis options: oneClick and runAfterFinish), so the "
        "installer itself carries third-party code of its own. That code is the StdUtils "
        "plug-in, which the script calls to start the app as the logged-in user rather than "
        "as the installer (StdUtils.ExecShellAsUser), and it is licensed under the GNU "
        "Lesser General Public License 2.1: its notice, its own header as electron-builder "
        "ships it, the notice of the Base64 encoder/decoder it embeds, which came from the "
        "Apache HTTP server project, the author's clarification that embedding it in an "
        "installer is permitted, and the license in full follow.",
    )
    paragraph(
        stream,
        "This section is Windows-only by nature. The Mac builds have no installer program: "
        "packaging/build.sh and electron-builder put the .app in a .dmg with macOS's own "
        "tools, so no third-party installer code runs on a Mac.",
    )
    for item in installer_entries():
        entry(stream, item)

    heading(stream, "4. npm packages the app runs")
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

    heading(stream, "5. Fonts in the Settings window")
    paragraph(
        stream,
        "The Settings window's typefaces are five web fonts, shipped as woff2 files in "
        "electron/settings/renderer/fonts (and, for the views, in web/shared/fonts), each "
        "next to the license file reproduced below. Four are under the SIL Open Font License "
        "1.1. TeX Gyre Heros is under the GUST Font License, which is the LaTeX Project "
        "Public License 1.3c with GUST's request about renaming derived fonts.",
    )
    for item in font_entries():
        entry(stream, item)

    heading(stream, "6. Icons and ported styles in the web views")
    paragraph(
        stream,
        "The views are plain JavaScript and CSS, not packages, and two pieces of other "
        "people's work are in them: Lucide's icons, which web/shared/icons/ carries the SVGs "
        "of (Lucide derives a number of them from Feather), and Stanza's SwiftUI styles, "
        "which the Liquid, Map and Notifications views re-express in JavaScript, CSS and "
        "Canvas because a browser cannot run SwiftUI. Each one's license file ships in web/, "
        "and is reproduced here.",
    )
    for item in web_entries():
        entry(stream, item)

    heading(stream, "7. The bundled backend: CPython and the libraries it links")
    paragraph(
        stream,
        f"The installer's backend is CPython {CPYTHON}, frozen by PyInstaller "
        "(packaging/afterglow-backend.spec) into one folder, so the installed app needs no "
        "Python. The interpreter carries the libraries below: TLS for the lyrics and artwork "
        "lookups, compression, SQLite and FFI. Which copies a build has depends on the "
        "Python build it was made from: the Windows installer freezes PCbuild's CPython, and "
        "the two Mac builds freeze the python.org one, so each section says what it links. "
        "Windows' own system DLLs (the Universal C Runtime, the Windows API) are used, never "
        "copied: they come with Windows, as macOS's system libraries do with macOS.",
    )
    paragraph(
        stream,
        "The versions are those of the CPython the builds freeze, read from that release's "
        "own build files and recorded in licenses/CPython/externals.json: PCbuild's "
        "get_externals.bat for Windows, Mac/BuildScript/build-installer.py for the python.org "
        "installer. A dash means the component does not report its patch version; its license "
        "text is the same across patch releases.",
    )
    entry(
        stream,
        Entry(
            "CPython",
            CPYTHON,
            "PSF-2.0",
            "https://github.com/python/cpython",
            vendored_texts("CPython"),
            note="The interpreter itself, the same release in both builds.",
        ),
    )

    heading(stream, f"7.1 Windows: CPython {CPYTHON} as PCbuild builds it")
    paragraph(
        stream,
        "PCbuild's CPython fetches and compiles the libraries in this section, and "
        "packaging/build.ps1 freezes the result. Some are separate DLLs in the backend's "
        "folder (libcrypto-3.dll, libssl-3.dll, sqlite3.dll, libffi-8.dll); zlib, bzip2, XZ "
        "Utils, Expat and mpdecimal are compiled into the extension modules that use them. "
        "The C++ runtime the build links is the last entry.",
    )
    for item in runtime_entries("windows"):
        entry(stream, item)

    heading(stream, f"7.2 macOS: CPython {CPYTHON} as python.org builds it")
    paragraph(
        stream,
        "The python.org installer builds its own OpenSSL, XZ Utils and SQLite and links them "
        "into the framework, which packaging/build.sh then freezes. Expat and mpdecimal are "
        "compiled in from the copy in CPython's source tree. zlib, bzip2 and libffi are the "
        "macOS SDK's own libraries (/usr/lib): the installer builds no copy of them, they are "
        "used and never copied into the app, and their terms come with macOS rather than with "
        "Afterglow. The installer's Tcl/Tk and ncurses are not in Afterglow either: the spec "
        "excludes tkinter, and nothing in the backend imports curses.",
    )
    for item in runtime_entries("macos"):
        entry(stream, item)

    heading(stream, "8. Python packages in the backend")
    shipped, tooling, declared = python_entries(offline)
    paragraph(
        stream,
        "The pinned packages the installer builds the backend from (packaging/"
        "requirements-build.txt on Windows, packaging/requirements-build-mac.txt on a Mac) and "
        "what the backend imports at run time (requirements.txt): one list, with the pinned "
        "versions. Windows-only packages (winrt-*, pycaw, comtypes) and Mac-only ones (PyObjC, "
        "uvloop) are both listed, because each installer ships its own half. The license files "
        "are the ones inside the wheel for each platform, which is what pip installs there: "
        "no version is described by a text it did not come with.",
    )
    paragraph(
        stream,
        "Some wheels bundle more than their own code, and their license files say what: "
        "NumPy's carries OpenBLAS, LAPACK and the GCC runtime library with its exception; "
        "Pillow's carries libjpeg-turbo, libwebp, Freetype, OpenJPEG, libtiff and lcms2 on "
        "Windows, and AOM, dav1d, libyuv and the X11 libraries (libxcb, libXau, libXdmcp) on "
        "a Mac. Those files are reproduced in full below, per platform where they differ, so "
        "the components each wheel bundles are covered.",
    )
    paragraph(
        stream,
        "Two wheels compile a library in front of their own code and carry no license file "
        "for it: PyYAML's _yaml extension module is LibYAML, and watchfiles' is written in "
        "Rust with PyO3. Those are listed under the package that carries them, on a line "
        "beginning \"Bundled:\", with their own licenses in full; their versions and the "
        "record of where each text came from are in licenses/, not in a wheel.",
    )
    for item in shipped:
        entry(stream, item)

    heading(stream, "9. Build tooling: PyInstaller and what it needs")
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

    heading(stream, "10. Map data: GeoNames")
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

    heading(stream, "11. What ships, and how this file is made")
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
        "texts from the pinned wheels themselves (downloaded per platform with pip, and kept "
        "in a cache) and from electron/node_modules, so a text can never describe a version "
        "other than the one named. The C libraries CPython links have no license file in any "
        "artifact, so their versions are recorded in licenses/CPython/externals.json, from "
        "CPython's own build files at the pinned tag, and their texts and the LaTeX Project "
        "Public License come from licenses/, which licenses/README.md documents one by one.",
    )

    while stream and stream[-1] == "":
        stream.pop()
    return "\n".join(stream) + "\n", declared_files(declared)


def declared_files(declared: dict[str, dict[str, set[str]]]) -> dict:
    """licenses/declared-files.json: the license files each pinned wheel declares.

    A record of what the generator was told to reproduce, written beside the notices so a
    test can check the committed file without a wheel cache: CI has no wheels, and a text
    that goes missing from the notices must still fail there. Each name carries the SHA-256
    of every text the platforms' wheels carry for it, so the test checks the bodies the
    notices reproduce and not only their headings.
    """
    pins = python_pins()
    return {
        "_provenance": [
            "The license files each pinned wheel's metadata declares (Core Metadata's "
            "License-File), per package and version, with the SHA-256 of each text the "
            "platforms' wheels carry for it, as the notices reproduce them.",
            "Written by tools/build_notices.py beside THIRD-PARTY-NOTICES.txt; "
            "tests/test_notices.py checks that the committed notices carry every name here, "
            "and that each name's texts have the hashes recorded here, which needs no wheel "
            "cache.",
            "Regenerate with: python tools/build_notices.py",
        ],
        "packages": {
            key: {
                "name": pins[key]["name"],
                "version": pins[key]["version"],
                "declared": {
                    name: sorted(
                        hashlib.sha256(text.encode("utf-8")).hexdigest() for text in bodies
                    )
                    for name, bodies in sorted(texts.items())
                },
            }
            for key, texts in sorted(declared.items())
        },
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"where to write it (default: {DEFAULT_OUT})")
    parser.add_argument(
        "--offline",
        action="store_true",
        help="use only the wheel cache: a missing wheel is an error, not a download",
    )
    parser.add_argument(
        "--refresh-externals",
        action="store_true",
        help=f"rewrite {EXTERNALS.relative_to(REPO)} from CPython {CPYTHON}'s build files",
    )
    args = parser.parse_args(argv)

    if args.refresh_externals:
        return refresh_externals()

    text, manifest = build(offline=args.offline)
    if str(args.out) == "-":
        sys.stdout.reconfigure(encoding="utf-8")  # copyright names are not all ASCII
        sys.stdout.write(text)
        return 0
    args.out.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {args.out} ({len(text.splitlines())} lines, {len(text) // 1024} kB)")
    if args.out == DEFAULT_OUT:
        # The manifest describes the file just written, so it is rewritten with it and only
        # then: --out elsewhere says nothing about what the repository should keep.
        MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(f"wrote {MANIFEST} ({len(manifest['packages'])} packages' declared license files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

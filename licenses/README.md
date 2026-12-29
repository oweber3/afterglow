Reference license texts for components Afterglow ships but cannot read off a wheel,
and the records that say which versions those components are.

`tools/build_notices.py` takes every Python package's license text out of the wheel
itself: it downloads the pinned wheel for each platform that installs the package
(Windows amd64, macOS arm64, macOS x86_64) and reads the files the wheel declares and
carries. What lives here is what no wheel, tarball or repository carries.

Three kinds of component are not in any wheel:

  * the C libraries CPython links and PyInstaller freezes with it (OpenSSL, zlib,
    bzip2, XZ Utils, SQLite, Expat, libffi, mpdecimal) and the Microsoft runtime: they
    are compiled into Python's own DLLs and extension modules, and ship no license file
    of their own;
  * the native libraries a wheel compiles in front of its own code, which its license
    files do not cover: LibYAML inside PyYAML's _yaml extension module, and PyO3 inside
    watchfiles'. The generator lists them under the package that carries them, on a
    line beginning "Bundled:", from BUNDLED in tools/build_notices.py;
  * the LaTeX Project Public License that the TeX Gyre Heros font is used under (which
    its GUST notice points at, and which the font's folder does not carry), and the
    StdUtils NSIS plug-in that Afterglow-Setup.exe embeds, with the notice of the
    Apache-origin Base64 encoder/decoder that plug-in in turn embeds.

One npm package is in the same position: lazy-val publishes no license file at all, in
its tarball or in its repository, so its MIT text is written out here too (NPM_FALLBACKS
in tools/build_notices.py). The generator stops if another npm production package turns
up with no text of its own and no fallback here.

For those, this folder holds the text of the release that ships. The generator inlines
these files verbatim, so the notices come out the same whichever machine generated them.

`CPython/externals.json` is a record rather than a text: the versions of the C libraries
the pinned CPython links, per platform, derived from that CPython release's own build
files by `tools/build_notices.py --refresh-externals`. The notices print their versions
from it, so a CPython bump is one command and a diff, not a table edited by hand.

`declared-files.json` is the other record: the license files each pinned wheel's metadata
declares (License-File), per package and version, with the SHA-256 of every text the
platforms' wheels carry for it, which the generator writes beside the notices.
tests/test_notices.py checks that the committed notices carry every name in it and that
each one's body has the hash recorded here, and it needs no wheel cache, so a text dropped
from the notices, or altered in them, fails on CI as well.

Provenance: version, where the text came from.
  CPython/LICENSE.txt                CPython 3.12.10, python.org Windows install
                                     (LICENSE.txt next to python.exe). The same text is
                                     in the python.org macOS installer, which the Mac
                                     builds freeze.
  CPython/externals.json             the C libraries CPython 3.12.10 links, from
                                     PCbuild/get_externals.bat (the 'set libraries='
                                     lines, Windows) and Mac/BuildScript/
                                     build-installer.py (library_recipes(), the python.org
                                     installer) at tag v3.12.10, plus the Expat and
                                     mpdecimal versions in CPython's own source tree
                                     (Modules/expat/expat.h XML_*_VERSION,
                                     Modules/_decimal/libmpdec/mpdecimal.h MPD_VERSION).
                                     macOS links zlib, bzip2 and libffi from the SDK
                                     (/usr/lib) and the installer builds no copy of them,
                                     so they are not in the macOS record: they ship with
                                     macOS, not with Afterglow.
  OpenSSL/LICENSE.txt                OpenSSL 3.0.16, LICENSE.txt in the release
                                     (Apache-2.0)
  zlib/LICENSE.txt                   zlib 1.3.1, LICENSE in the release
  bzip2/LICENSE.txt                  bzip2 1.0.8, LICENSE in the release
  xz-utils/COPYING                   XZ Utils 5.2.5, COPYING in the release: liblzma is
                                     in the public domain. The Windows CPython builds
                                     5.2.5 and the macOS installer builds 5.2.3, whose
                                     COPYING differs from this one in a single URL and
                                     says the same thing. (XZ Utils 5.6 and later
                                     relicense liblzma under 0BSD instead: if a CPython
                                     bump reaches one, this file and the license label
                                     in tools/build_notices.py change with it.)
  sqlite/LICENSE.txt                 SQLite 3.49.1: the dedication at the top of
                                     sqlite3.h ("the author disclaims copyright")
  expat/COPYING                      Expat 2.7.1, expat/COPYING in the release
  libffi/LICENSE.txt                 libffi 3.4.4, LICENSE in the release
  mpdecimal/LICENSE.txt              mpdecimal 2.5.1, LICENSE.txt in the release
  LPPL-1.3c.txt                      the LaTeX Project Public License 1.3c, from
                                     https://www.latex-project.org/lppl/lppl-1-3c.txt;
                                     the license the TeX Gyre Heros font is used under
                                     (its GUST-FONT-LICENSE.txt states the request GUST
                                     adds to it, and ships beside the font)
  StdUtils/NOTICE.txt                the StdUtils plug-in's notice: the License section
                                     of https://muldersoft.com/docs/stdutils_readme.html
                                     (Copyright (C) 2004-2018 LoRd_MuldeR), including the
                                     clarification its author adds to the LGPL 2.1 that
                                     an installer embedding the plug-in verbatim is "a
                                     work that uses the Library". Word for word, wrapped
                                     to 78 columns. The plug-in's own header, which the
                                     notices carry before this text, is read at build
                                     time from electron-builder's own copy
                                     (templates/nsis/include/StdUtils.nsh), so it cannot
                                     drift from the plug-in the installer stamps in.
  StdUtils/Base64-NOTICE.txt         the copyright notice, conditions and disclaimer of the
                                     Base64 encoder/decoder inside the plug-in, which began
                                     in the Apache HTTP server project: the Acknowledgment
                                     section of
                                     https://muldersoft.com/docs/stdutils_readme.html, line
                                     for line as its author reproduces them. Those terms
                                     require a binary distribution to reproduce them, and
                                     the plug-in's .nsh header does not carry them.
  StdUtils/LGPL-2.1.txt              the GNU Lesser General Public License 2.1, from
                                     https://www.gnu.org/licenses/old-licenses/lgpl-2.1.txt
  lazy-val/LICENSE.txt               the MIT text, with the copyright holder lazy-val's
                                     published package.json gives (Vladimir Krivosheev,
                                     its author): the package has no license file to copy,
                                     in the tarball (lazy-val 1.0.5) or in
                                     https://github.com/develar/lazy-val. Upstream states
                                     no year, so none is invented here.
  pyo3/LICENSE-MIT                   PyO3 0.29.0, LICENSE-MIT at
                                     https://raw.githubusercontent.com/PyO3/pyo3/v0.29.0/LICENSE-MIT
                                     The version is watchfiles 1.3.0's: its Cargo.lock
                                     pins pyo3 0.29.0, and PyYAML and it are the only
                                     wheels here that compile Rust or a C library in.
  pyo3/LICENSE-APACHE                PyO3 0.29.0, LICENSE-APACHE at the same tag
                                     (PyO3 is MIT OR Apache-2.0: both texts ship, and a
                                     user takes either)
  libyaml/LICENSE.txt                LibYAML 0.2.6, License at
                                     https://raw.githubusercontent.com/yaml/libyaml/0.2.6/License
                                     The version is PyYAML 6.0.4's: the workflow that
                                     builds its release wheels clones LibYAML at that ref
                                     (ci.yaml, LIBYAML_REF), and the wheel compiles it in.
  PyInstaller/hooks-APACHE-2.0.txt   Apache-2.0, the license PyInstaller's runtime hooks
                                     (pyi_rth_*.py, compiled into the frozen backend)
                                     are under;
                                     https://www.apache.org/licenses/LICENSE-2.0.txt
  GeoNames/LICENSE.txt               the CC BY 4.0 legal code the Map view's place data
                                     is used under;
                                     https://creativecommons.org/licenses/by/4.0/legalcode.txt
  pyobjc/LICENSE.txt                 PyObjC 13.1: the LICENSE.txt in
                                     pyobjc-framework-Cocoa 13.1's wheel, used for
                                     pyobjc-core, whose own wheel carries no license
                                     file (same project, same license, and
                                     VENDORED in tools/build_notices.py says so)
  MSVC-runtime/NOTICE.txt            written for this repository: Microsoft's
                                     redistributable terms are not a text file
                                     Afterglow can copy (see the file)

Nothing here is shipped as a folder. The shipped artifact is THIRD-PARTY-NOTICES.txt,
which reproduces these texts in full next to the ones read from the wheels and from
electron/node_modules.

Reference license texts for components Afterglow ships but cannot read off a wheel,
and the records that say which versions those components are.

`tools/build_notices.py` takes every Python package's license text out of the wheel
itself: it downloads the pinned wheel for each platform that installs the package
(Windows amd64, macOS arm64, macOS x86_64) and reads the files the wheel declares and
carries. Nothing about a Python package belongs here, with one exception noted below.

Two kinds of component are not in any wheel:

  * the C libraries CPython links and PyInstaller freezes with it (OpenSSL, zlib,
    bzip2, XZ Utils, SQLite, Expat, libffi, mpdecimal) and the Microsoft runtime: they
    are compiled into Python's own DLLs and extension modules, and ship no license file
    of their own;
  * the LaTeX Project Public License that the TeX Gyre Heros font is used under, which
    its GUST notice points at, and which the font's folder does not carry.

For those, this folder holds the text of the release that ships. The generator inlines
these files verbatim, so the notices come out the same whichever machine generated them.

`CPython/externals.json` is a record rather than a text: the versions of the C libraries
the pinned CPython links, per platform, derived from that CPython release's own build
files by `tools/build_notices.py --refresh-externals`. The notices print their versions
from it, so a CPython bump is one command and a diff, not a table edited by hand.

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

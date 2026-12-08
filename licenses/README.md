Reference license texts for components Afterglow ships but cannot read off the
machine that generates THIRD-PARTY-NOTICES.txt.

`tools/build_notices.py` takes every license text it can from the installed
Python distributions (`importlib.metadata`, so the pinned build venv) and from
`electron/node_modules`. Two kinds of component are not there to read:

  * the other platform's packages: the Windows build cannot install PyObjC,
    uvloop or macholib, and the Mac build cannot install winrt-*, pycaw,
    comtypes, psutil, colorama, pefile or pywin32-ctypes;
  * the C libraries CPython links and PyInstaller freezes with it (OpenSSL,
    zlib, bzip2, XZ Utils, SQLite, Expat, libffi, mpdecimal) and the Microsoft
    runtime: they are compiled into Python's own DLLs and extension modules, and
    ship no license file of their own.

For those, this folder holds the text from the release that ships. The generator
inlines these files verbatim, so the notices come out the same whichever
platform generated them, and it checks a vendored text against the installed
copy whenever the package is installed here. Update a file here when its
component's version changes (packaging/requirements-build*.txt, or the CPython
the build uses).

The texts of the packages that *are* installed are not copied here: the
generator reads them out of the package itself.

Provenance: version, where the text came from.
  CPython/LICENSE.txt                CPython 3.12.10, python.org Windows install
                                     (LICENSE.txt next to python.exe)
  OpenSSL/LICENSE.txt                OpenSSL 3.0.16, LICENSE.txt in the release
                                     (Apache-2.0)
  zlib/LICENSE.txt                   zlib 1.3.1, LICENSE in the release
  bzip2/LICENSE.txt                  bzip2 1.0.8, LICENSE in the release
  xz-utils/COPYING                   XZ Utils 5.6.2, COPYING (0BSD)
  sqlite/LICENSE.txt                 SQLite 3.49.1: the dedication at the top of
                                     sqlite3.h ("the author disclaims copyright")
  expat/COPYING                      Expat 2.7.1, expat/COPYING in the release
  libffi/LICENSE.txt                 libffi 3.4.4, LICENSE in the release
  mpdecimal/LICENSE.txt              mpdecimal 2.5.1, LICENSE.txt in the release
  colorama/LICENSE.txt               colorama 0.4.6, licenses/LICENSE.txt
  comtypes/LICENSE.txt               comtypes 1.5.0, licenses/LICENSE.txt
  pefile/LICENSE                     pefile 2024.8.26, LICENSE
  psutil/LICENSE                     psutil 7.2.2, LICENSE
  pycaw/LICENSE                      pycaw 20260927, licenses/LICENSE
  pywin32-ctypes/LICENSE.txt         pywin32-ctypes 0.2.3, licenses/LICENSE.txt
  winrt/LICENSE                      winrt-runtime 4.2.1, licenses/LICENSE; the
                                     four winrt-Windows.* 4!10.0.28000.2957
                                     wheels ship the same text
  pyobjc/LICENSE.txt                 PyObjC 13.1: the LICENSE.txt in
                                     pyobjc-framework-Cocoa 13.1's wheel; the
                                     pyobjc-core wheel ships no copy, and it is
                                     the same project and license
  uvloop/LICENSE-MIT,
  uvloop/LICENSE-APACHE             uvloop 0.23.0, both files from its wheel
  macholib/LICENSE                   macholib 1.16.4, LICENSE from its wheel
  PyInstaller/hooks-APACHE-2.0.txt   Apache-2.0, the license PyInstaller's
                                     runtime hooks (pyi_rth_*.py, compiled into
                                     the frozen backend) are under;
                                     https://www.apache.org/licenses/LICENSE-2.0.txt
  GeoNames/LICENSE.txt               the CC BY 4.0 legal code the Map view's
                                     place data is used under;
                                     https://creativecommons.org/licenses/by/4.0/legalcode.txt
  MSVC-runtime/NOTICE.txt            written for this repository: Microsoft's
                                     redistributable terms are not a text file
                                     Afterglow can copy (see the file)

Nothing here is shipped as a folder. The shipped artifact is
THIRD-PARTY-NOTICES.txt, which reproduces these texts in full next to the ones
read from the installed packages.

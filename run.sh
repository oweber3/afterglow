#!/bin/sh
# Start Afterglow on a Mac (run.ps1's twin). Creates the Python environment on first run.
#   ./run.sh            start the server
#   ./run.sh --open     start and open the test page in your browser
#   ./run.sh --verbose  log every timing sample
set -e
cd "$(dirname "$0")"
py=.venv/bin/python

if [ ! -x "$py" ]; then
  echo "First run: creating Python environment..."
  if command -v python3.12 >/dev/null 2>&1; then base=python3.12; else base=python3; fi
  "$base" -c 'import sys; sys.exit(sys.version_info < (3, 12))' \
    || { echo "Python 3.12+ is required (install from python.org, then rerun)." >&2; exit 1; }
  "$base" -m venv .venv
  "$py" -m pip install --quiet --upgrade pip
  "$py" -m pip install --quiet -r requirements.txt
fi

exec "$py" -m afterglow "$@"
